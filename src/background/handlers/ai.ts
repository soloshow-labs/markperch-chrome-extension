import type { Request } from "../../contracts/messages";
import type { Providers } from "../../providers/client";
import {
  ServiceError,
  codeOf,
  endpoint,
  errorText,
  isLoopbackEndpoint,
  resolveProtocol,
} from "../../providers/config";
import {
  portraitModelRevision,
  resolvePortraitModelConfig,
} from "../../portraits/store";
import { excluded } from "../../recommendation/types";
import { recordUsage, usageSummary } from "../../storage/database";
import { requireSession, type HandlerContext } from "./settings";

export type AiRequest = Extract<
  Request,
  {
    type:
      | "ai-get"
      | "ai-save"
      | "ai-test"
      | "ai-profiles-get"
      | "ai-profile-save"
      | "ai-profile-delete"
      | "ai-models-list"
      | "usage-summary-get"
      | "index-status"
      | "index-start"
      | "title-search"
      | "recommendation-state"
      | "recommendation-start"
      | "recommendation-poll"
      | "recommendation-cancel";
  }
>;

export function createAiHandler(ctx: HandlerContext) {
  const connectionTests = new Map<
    string,
    Promise<
      Awaited<ReturnType<Providers["test"]>> & {
        revision: number;
        checkedAt: number;
      }
    >
  >();

  return async function handleAi(
    request: AiRequest,
    sender: chrome.runtime.MessageSender,
  ): Promise<unknown> {
    if (
      request.type === "recommendation-state" ||
      request.type === "recommendation-start" ||
      request.type === "recommendation-poll" ||
      request.type === "recommendation-cancel"
    ) {
      const { sid, page, verify } = requireSession(
        ctx,
        request.sessionId,
        sender,
      );
      if (request.type === "recommendation-cancel") {
        // Always let the session owner cancel an in-flight paid task even if the page navigated.
        ctx.recommendations.cancel(sid, request.requestId);
        return true;
      }
      if (!(await verify(sid))) throw Error("页面已改变，请重新打开面板");

      if (request.type === "recommendation-state") {
        const settings = await ctx.readRecSettings();
        return {
          enabled: settings.enabled,
          excluded: excluded(page.url, settings.excludedOrigins),
        };
      }
      if (request.type === "recommendation-start") {
        return ctx.recommendations.start(
          sid,
          page,
          request.deep,
          request.retry,
        );
      }
      return ctx.recommendations.poll(sid, request.requestId);
    }

    if (!ctx.trustedPage(sender, "/options.html"))
      throw Error("请在扩展设置页操作");

    try {
      switch (request.type) {
        case "ai-get":
          return await ctx.vault.list();
        case "ai-profiles-get":
          return await ctx.vault.listProfiles();
        case "ai-profile-save": {
          ctx.recommendations.invalidate();
          await ctx.vault.saveProfile(request.profile);
          ctx.recommendations.invalidate();
          ctx.notifyInvalidated();
          return await ctx.vault.listProfiles();
        }
        case "ai-profile-delete": {
          ctx.recommendations.invalidate();
          await ctx.vault.deleteProfile(request.id);
          ctx.recommendations.invalidate();
          ctx.notifyInvalidated();
          return await ctx.vault.listProfiles();
        }
        case "usage-summary-get":
          return await usageSummary(ctx.db, request.days ?? 30);
        case "ai-models-list": {
          const url = endpoint(request.endpoint);
          const protocol = resolveProtocol({
            provider: request.provider,
            protocol: request.protocol,
          });
          const noAuth = request.noAuth === true && isLoopbackEndpoint(url);
          let secretOverride: string | undefined;
          if (noAuth) secretOverride = "";
          else if (request.secret !== undefined && request.secret.trim())
            secretOverride = request.secret.trim();
          else if (request.profileId)
            secretOverride = await ctx.vault.profileSecret(
              request.profileId,
              url,
            );
          else {
            const saved = await ctx.vault.config(request.capability);
            if (saved && saved.endpoint === url)
              secretOverride = await ctx.vault.secret(saved);
            else throw new ServiceError("credentials");
          }
          return await ctx.providers.listModels(
            {
              capability: request.capability,
              provider: request.provider,
              protocol,
              endpoint: url,
              model: "",
              revision: 0,
            },
            undefined,
            { secretOverride },
          );
        }
        case "ai-save": {
          ctx.recommendations.invalidate();
          const [prevText, prevJev] = await Promise.all([
            ctx.vault.config("text"),
            ctx.vault.config("jev"),
          ]);
          const prevPortraitRev = portraitModelRevision(
            resolvePortraitModelConfig(prevText, prevJev),
          );
          await ctx.vault.save(request.config);
          const [nextText, nextJev] = await Promise.all([
            ctx.vault.config("text"),
            ctx.vault.config("jev"),
          ]);
          const nextPortraitRev = portraitModelRevision(
            resolvePortraitModelConfig(nextText, nextJev),
          );
          if (
            (request.config.capability === "text" ||
              request.config.capability === "jev") &&
            prevPortraitRev !== nextPortraitRev
          ) {
            await ctx.db.transaction("rw", ctx.db.meta, async () => {
              await ctx.db.meta.put({
                key: "portraitRevision",
                value:
                  ((await ctx.db.meta.get("portraitRevision"))?.value ?? 0) + 1,
              });
            });
            void ctx.pumpIndexes();
          }
          ctx.recommendations.invalidate();
          ctx.notifyInvalidated();
          return await ctx.vault.list();
        }
        case "ai-test": {
          const config = await ctx.vault.config(request.capability);
          if (!config) throw new ServiceError("configuration");
          const key = `${config.capability}:${config.revision}`;
          let pending = connectionTests.get(key);
          if (!pending) {
            let testReqs = 0;
            let testIn = 0;
            let testOut = 0;
            let testCached = 0;
            const measured = ctx.providers.measure(
              () => {
                testReqs++;
              },
              (i, o, _cfg, cached = 0) => {
                testIn += i;
                testOut += o;
                testCached += cached;
              },
            );
            pending = measured
              .test(config)
              .then(async (result) => {
                if (testReqs > 0)
                  void recordUsage(ctx.db, {
                    capability: config.capability,
                    provider: config.provider,
                    model: config.model,
                    requests: testReqs,
                    inputTokens: testIn,
                    outputTokens: testOut,
                    ...(testCached > 0
                      ? { cachedInputTokens: testCached }
                      : {}),
                  }).catch(() => {});
                return {
                  ...result,
                  ...(await ctx.vault.recordConnectionTest(config, result)),
                };
              })
              .finally(() => connectionTests.delete(key));
            connectionTests.set(key, pending);
          }
          const result = await pending;
          if (
            (await ctx.vault.config(config.capability))?.revision !==
            config.revision
          )
            throw new ServiceError("conflict");
          return result;
        }
        case "index-start": {
          await ctx.mirror.refresh();
          if (request.semantic) await ctx.indexer.startSemantic(request.retry);
          else await ctx.indexer.retryLocal();
          void ctx.pumpIndexes();
          return await ctx.indexer.indexProgress();
        }
        case "title-search": {
          await ctx.mirror.refresh();
          return await ctx.indexer.searchTitles(request.query);
        }
        case "index-status": {
          if (ctx.mirror.pending) await ctx.mirror.refresh();
          const progress = await ctx.indexer.indexProgress();
          const localJob = progress.find((j) => j.id === "local");
          if (
            !localJob ||
            localJob.stale ||
            progress.some(
              (j) =>
                !j.stale && (j.status === "pending" || j.status === "running"),
            )
          )
            void ctx.pumpIndexes();
          return progress;
        }
      }
    } catch (error) {
      throw Error(`AI 设置：${errorText[codeOf(error)]}`);
    }
  };
}
