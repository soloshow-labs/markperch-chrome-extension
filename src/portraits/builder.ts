import { recordUsage, type Database } from "../storage/database";
import type { Providers } from "../providers/client";
import { ServiceError, codeOf, type ModelConfig } from "../providers/config";
import { concurrentMap } from "../recommendation/grouping";
import type { Language } from "../i18n/core";
import type { PortraitInput } from "./evidence";
import {
  portraitSystemPrompt,
  portraitDataPrompt,
  parsePortrait,
  PORTRAIT_PROMPT_VERSION,
  type PageSnippet,
} from "./model";
import {
  portraitModelRevision,
  publishPortrait,
  type PortraitRecord,
} from "./store";
export type PortraitProgress = {
  stage: "reading" | "requesting" | "saving";
  step: 1 | 2;
  completed: number;
  total: number;
};
export type PortraitPorts = {
  onProgress?: (progress: PortraitProgress) => void;
  read: (
    title: string,
    url: string,
    signal: AbortSignal,
  ) => Promise<PageSnippet>;
  check: () => Promise<void>;
  language?: Language;
  force?: boolean;
};
/** Caller holds a cross-document Web Lock. No automatic replay after a failed paid request. */
export async function buildPortrait(
  db: Database,
  providers: Providers,
  config: ModelConfig,
  input: PortraitInput,
  ports: PortraitPorts,
  signal: AbortSignal,
): Promise<PortraitRecord> {
  signal.throwIfAborted();
  await ports.check();
  const old = await db.portraits.get(input.folder.id);
  const sameExactInput =
    old?.sourceHash === input.sourceHash &&
    (old?.neighborHash ?? undefined) === (input.neighborHash ?? undefined);
  const expectedRev = portraitModelRevision(config);
  if (
    !ports.force &&
    sameExactInput &&
    old?.modelRevision === expectedRev &&
    old.status === "ready"
  )
    return old;
  const resumable = !ports.force && sameExactInput ? old : undefined;
  const priorReady =
    old?.status === "ready" && old.portrait
      ? {
          ...old,
          usage: { ...old.usage },
        }
      : undefined;
  const record: PortraitRecord = {
    folderId: input.folder.id,
    sourceHash: input.sourceHash,
    structuralHash: input.structuralHash,
    neighborHash: input.neighborHash,
    baselineBookmarkIds: input.bookmarkIds,
    modelRevision: expectedRev,
    status: "reading",
    step: resumable?.draft ? 2 : 1,
    draft: resumable?.draft,
    promptVersion: resumable?.draft ? resumable.promptVersion : undefined,
    titleCount: input.titles.length,
    pagesRead: resumable?.draft ? resumable.pagesRead : 0,
    pagesAvailable: resumable?.draft ? resumable.pagesAvailable : 0,
    updatedAt: Date.now(),
    usage: old?.usage
      ? { ...old.usage }
      : {
          requests: 0,
          measured: 0,
          input: 0,
          output: 0,
        },
  };
  const save = async () => {
    record.updatedAt = Date.now();
    if (priorReady) {
      // Preserve an already-ready portrait across mid-run stops, errors, or tab closes;
      // only persist updated usage counters before potentially billable calls.
      if (record.status === "requesting") {
        await db.portraits.put({
          ...priorReady,
          usage: { ...record.usage },
        });
      }
      return;
    }
    await db.portraits.put(record);
  };
  let runRequests = 0;
  let runInput = 0;
  let runOutput = 0;
  let runCachedInput = 0;
  const measured = providers.withDispatchCheck(ports.check).measure(
    () => {
      runRequests++;
    },
    (i, o, _cfg, cachedInput = 0) => {
      record.usage.measured++;
      record.usage.input += i;
      record.usage.output += o;
      if (cachedInput > 0) {
        record.usage.cachedInput =
          (record.usage.cachedInput ?? 0) + cachedInput;
      }
      runInput += i;
      runOutput += o;
      runCachedInput += cachedInput;
    },
  );
  try {
    while (true) {
      record.status = "reading";
      await save();
      const start = record.step === 1 ? 0 : 10;
      const batch = input.titles.slice(start, start + 10);
      let completed = 0;
      const report = (stage: PortraitProgress["stage"]) =>
        ports.onProgress?.({
          stage,
          step: record.step,
          completed,
          total: batch.length,
        });
      report("reading");
      const pages = await concurrentMap(batch, 3, signal, async (b) => {
        const page = await ports.read(b.title, b.url, signal);
        signal.throwIfAborted();
        completed++;
        report("reading");
        return page;
      });
      signal.throwIfAborted();
      await ports.check();
      const available = pages.filter(
        (p) => p.available && p.text.trim(),
      ).length;
      if (record.step === 2 && record.draft && available === 0) {
        // All sampled titles were already sent with the first request. Without
        // new readable bodies there is no new evidence for a second paid call.
        record.pagesRead = start + pages.length;
        record.portrait = record.draft;
        record.draft = undefined;
        record.status = "ready";
        record.expansionSkipped = "no-new-content";
        report("saving");
        await publishPortrait(db, record);
        return record;
      }
      const system = portraitSystemPrompt(ports.language ?? "zh-CN");
      const prompt = portraitDataPrompt(input, pages, record.draft);
      // Persist request intent BEFORE issuing a potentially billable call.
      record.status = "requesting";
      record.usage.requests++;
      await save();
      report("requesting");
      const portrait = parsePortrait(
        await measured.text(config, prompt, signal, {
          maxTokens: 2048,
          task: "portrait",
          system,
          json: true,
        }),
      );
      // Input contains positive examples only; negative filing rules need explicit user evidence.
      portrait.excludes = [];
      signal.throwIfAborted();
      await ports.check();
      record.promptVersion = PORTRAIT_PROMPT_VERSION;
      record.pagesRead = start + pages.length;
      record.pagesAvailable =
        (record.step === 2 ? record.pagesAvailable : 0) + available;
      if (record.step === 1 && portrait.needsMore && input.titles.length > 10) {
        record.draft = portrait;
        record.step = 2;
        record.status = "expanding";
        await save();
        continue;
      }
      record.portrait = portrait;
      record.status = "ready";
      record.draft = undefined;
      report("saving");
      await publishPortrait(db, record);
      return record;
    }
  } catch (error) {
    if (priorReady) {
      if (
        record.usage.requests !== priorReady.usage.requests ||
        record.usage.measured !== priorReady.usage.measured
      ) {
        await db.portraits
          .put({ ...priorReady, usage: { ...record.usage } })
          .catch(() => {});
      }
      throw error;
    }
    record.status = "error";
    record.errorCode = codeOf(error);
    if (
      error instanceof ServiceError &&
      [
        "text-output-limit",
        "text-no-final-content",
        "portrait-json",
        "portrait-schema",
      ].includes(error.diagnostic ?? "")
    )
      record.errorReason = error.diagnostic;
    await save();
    throw error;
  } finally {
    if (runRequests > 0)
      await recordUsage(db, {
        capability: "text",
        provider: config.provider,
        model: config.model,
        requests: runRequests,
        inputTokens: runInput,
        outputTokens: runOutput,
        ...(runCachedInput > 0 ? { cachedInputTokens: runCachedInput } : {}),
      }).catch(() => {});
  }
}
