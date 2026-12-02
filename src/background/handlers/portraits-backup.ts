import { ignoredFolderSet } from "../../bookmarks/learning-scope";
import type { Bookmark, Folder } from "../../contracts/domain";
import type { Request } from "../../contracts/messages";
import { portraitInput } from "../../portraits/evidence";
import {
  evaluatePortraitUsability,
  portraitModelRevision,
  resolvePortraitModelConfig,
  type PortraitRecord,
} from "../../portraits/store";
import { DEFAULT_PORTRAIT_FRESHNESS } from "../../recommendation/types";
import { resolveUniquePortraitTargets } from "../../settings/backup";
import type { HandlerContext } from "./settings";

export type PortraitsBackupRequest = Extract<
  Request,
  {
    type:
      "portrait-notify" | "backup-export-snapshot" | "backup-apply-portraits";
  }
>;

export type BackupExportSnapshotResult = {
  folders: Folder[];
  portraits: PortraitRecord[];
};

export type BackupApplyPortraitsResult = {
  activePortraits: number;
  portraitsNeedingReview: number;
  preservedPortraits: number;
  unresolvedPaths: string[];
};

export function createPortraitsBackupHandler(ctx: HandlerContext) {
  return async function handlePortraitsBackup(
    request: PortraitsBackupRequest,
    sender: chrome.runtime.MessageSender,
  ): Promise<unknown> {
    if (request.type === "portrait-notify") {
      if (
        !ctx.trustedPage(sender, "/portraits.html") &&
        !ctx.trustedPage(sender, "/options.html")
      ) {
        throw Error("未授权的页面");
      }
      ctx.recommendations.invalidate();
      void ctx.pumpIndexes();
      ctx.notifyInvalidated();
      return { ok: true };
    }

    if (!ctx.trustedPage(sender, "/options.html")) {
      throw Error("请在扩展设置页操作");
    }

    if (request.type === "backup-export-snapshot") {
      await ctx.mirror.refresh();
      const [folders, portraits] = await Promise.all([
        ctx.folders(),
        ctx.db.portraits.toArray(),
      ]);
      const result: BackupExportSnapshotResult = { folders, portraits };
      return result;
    }

    if (request.portraits.length === 0) {
      const empty: BackupApplyPortraitsResult = {
        activePortraits: 0,
        portraitsNeedingReview: 0,
        preservedPortraits: 0,
        unresolvedPaths: [],
      };
      return empty;
    }

    return ctx.serial(async (): Promise<BackupApplyPortraitsResult> => {
      await ctx.mirror.refresh();
      const [
        folderPool,
        allBookmarks,
        existingPortraitRows,
        recSettings,
        textConfig,
        jevConfig,
      ] = await Promise.all([
        ctx.folders(),
        ctx.db.bookmarks.toArray(),
        ctx.db.portraits.toArray(),
        ctx.readRecSettings(),
        ctx.vault.config("text"),
        ctx.vault.config("jev"),
      ]);

      const existingPortraits = new Map(
        existingPortraitRows.map((row) => [row.folderId, row]),
      );
      const effectiveIgnored = recSettings.ignoredFolderIds ?? [];
      const effectiveExcluded = recSettings.excludedOrigins;
      const ignoredSet = ignoredFolderSet(folderPool, effectiveIgnored);

      const byFolder = new Map<string, Bookmark[]>();
      for (const b of allBookmarks) {
        const list = byFolder.get(b.parentId);
        if (list) list.push(b);
        else byFolder.set(b.parentId, [b]);
      }

      const portraitModel = resolvePortraitModelConfig(textConfig, jevConfig);
      const textRev = portraitModelRevision(portraitModel);
      const freshness =
        recSettings.portraitFreshness ?? DEFAULT_PORTRAIT_FRESHNESS;
      const { matched, unresolvedPaths } = resolveUniquePortraitTargets(
        folderPool,
        request.portraits,
      );

      let activePortraits = 0;
      let portraitsNeedingReview = 0;
      let preservedPortraits = 0;
      const candidates: {
        record: PortraitRecord;
        verified: boolean;
        localInput: Awaited<ReturnType<typeof portraitInput>>;
      }[] = [];

      for (const { item, folder } of matched) {
        if (ignoredSet.has(folder.id)) continue;
        const localInput = await portraitInput(
          folder,
          folderPool,
          byFolder.get(folder.id) ?? [],
          effectiveExcluded,
          textRev,
          effectiveIgnored,
          { bookmarksByFolder: byFolder },
        );
        const sourceMatch =
          textRev !== 0 && item.sourceHash === localInput.sourceHash;
        const neighborMatch =
          (item.neighborHash ?? undefined) ===
          (localInput.neighborHash ?? undefined);
        const verified = sourceMatch && neighborMatch;
        const existing = existingPortraits.get(folder.id);
        const localState =
          textRev !== 0
            ? evaluatePortraitUsability(
                existing,
                localInput,
                textRev,
                freshness,
              )
            : { exactValid: false, softStale: false, usable: false };

        // Never let a stale imported portrait overwrite an active local portrait
        // (including soft-stale portraits still usable under current portraitFreshness),
        // and never let an older exact portrait overwrite a newer exact local portrait.
        if (
          (localState.usable && !verified) ||
          (localState.exactValid &&
            verified &&
            existing !== undefined &&
            item.updatedAt <= existing.updatedAt)
        ) {
          preservedPortraits++;
          continue;
        }

        candidates.push({
          verified,
          localInput,
          record: {
            folderId: folder.id,
            sourceHash: verified
              ? localInput.sourceHash
              : "imported-needs-review",
            ...(verified && localInput.structuralHash
              ? { structuralHash: localInput.structuralHash }
              : {}),
            ...(verified && localInput.neighborHash
              ? { neighborHash: localInput.neighborHash }
              : {}),
            ...(verified && localInput.bookmarkIds
              ? { baselineBookmarkIds: localInput.bookmarkIds }
              : {}),
            modelRevision: verified ? textRev : 0,
            status: "ready",
            step: 1,
            titleCount: localInput.titles.length,
            pagesRead: 0,
            pagesAvailable: 0,
            portrait: {
              purpose: item.portrait.purpose.slice(0, 240),
              includes: item.portrait.includes
                .slice(0, 4)
                .map((x) => x.slice(0, 100)),
              excludes: item.portrait.excludes
                .slice(0, 3)
                .map((x) => x.slice(0, 100)),
              distinctions: item.portrait.distinctions
                .slice(0, 3)
                .map((x) => x.slice(0, 100)),
              needsMore: item.portrait.needsMore,
            },
            updatedAt: item.updatedAt,
            usage: { requests: 0, measured: 0, input: 0, output: 0 },
          },
        });

        if (verified) activePortraits++;
        else portraitsNeedingReview++;
      }

      let wrotePortraits = false;
      if (candidates.length > 0) {
        await ctx.db.transaction(
          "rw",
          ctx.db.portraits,
          ctx.db.meta,
          async () => {
            const freshRows = await ctx.db.portraits.bulkGet(
              candidates.map((c) => c.record.folderId),
            );
            const finalToStore: PortraitRecord[] = [];
            for (let i = 0; i < candidates.length; i++) {
              const { record, verified, localInput } = candidates[i]!;
              const fresh = freshRows[i];
              const freshState =
                textRev !== 0
                  ? evaluatePortraitUsability(
                      fresh,
                      localInput,
                      textRev,
                      freshness,
                    )
                  : { exactValid: false, softStale: false, usable: false };
              if (
                (freshState.usable && !verified) ||
                (freshState.exactValid &&
                  verified &&
                  fresh !== undefined &&
                  record.updatedAt <= fresh.updatedAt)
              ) {
                if (verified) activePortraits--;
                else portraitsNeedingReview--;
                preservedPortraits++;
                continue;
              }
              finalToStore.push(record);
            }
            if (finalToStore.length > 0) {
              await ctx.db.portraits.bulkPut(finalToStore);
              await ctx.db.meta.put({
                key: "portraitRevision",
                value:
                  ((await ctx.db.meta.get("portraitRevision"))?.value ?? 0) + 1,
              });
              wrotePortraits = true;
            }
          },
        );
      }

      if (wrotePortraits) {
        ctx.recommendations.invalidate();
        void ctx.pumpIndexes();
        ctx.notifyInvalidated();
      }

      return {
        activePortraits,
        portraitsNeedingReview,
        preservedPortraits,
        unresolvedPaths,
      };
    });
  };
}
