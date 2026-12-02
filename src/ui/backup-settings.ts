import { t } from "../i18n/index";
import { getLanguage } from "../i18n/core";
import { saveLanguage } from "../i18n/storage";
import { getTheme, saveTheme } from "./theme";
import { rpc } from "./rpc";
import { icon } from "./icons";
import {
  buildBackupPayload,
  MAX_BACKUP_BYTES,
  parseBackupPayload,
  resolveUniqueFoldersByPath,
} from "../settings/backup";
import { resolveProtocol, type PublicConfig } from "../providers/config";
import type { PortraitRecord } from "../portraits/store";
import type { Folder, LocalSettings } from "../contracts/domain";
import type { RecommendationSettings } from "../recommendation/types";

export function mountBackupSettings(root: HTMLElement) {
  const card = document.createElement("section");
  card.className = "option-card";
  const heading = document.createElement("h2");
  heading.textContent = t("配置备份与恢复");
  const desc = document.createElement("p");
  desc.className = "muted";
  desc.textContent = t(
    "导出或导入目录说明、排除范围、外观偏好及模型路由信息。为保障安全，导出文件绝不包含任何 API Key。",
  );

  const actions = document.createElement("div");
  actions.className = "actions";
  const exportBtn = document.createElement("button");
  exportBtn.type = "button";
  exportBtn.append(
    icon("download", 14),
    document.createTextNode(t("导出备份（不含密钥）")),
  );
  const importBtn = document.createElement("button");
  importBtn.type = "button";
  importBtn.append(
    icon("upload", 14),
    document.createTextNode(t("导入备份 JSON")),
  );
  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = "application/json,.json";
  fileInput.hidden = true;
  fileInput.setAttribute("aria-label", t("选择备份文件"));
  actions.append(exportBtn, importBtn, fileInput);

  const status = document.createElement("p");
  status.className = "muted";
  status.setAttribute("role", "status");

  card.append(heading, desc, actions, status);
  root.append(card);

  exportBtn.onclick = async () => {
    exportBtn.disabled = true;
    status.textContent = "";
    try {
      const [entry, recommendation, configs, snapshot] = await Promise.all([
        rpc<LocalSettings>({ type: "settings-get" }),
        rpc<RecommendationSettings>({ type: "recommendation-settings-get" }),
        rpc<PublicConfig[]>({ type: "ai-get" }),
        rpc<{ folders: Folder[]; portraits: PortraitRecord[] }>({
          type: "backup-export-snapshot",
        }),
      ]);
      const payload = buildBackupPayload({
        theme: getTheme(),
        language: getLanguage(),
        entry,
        recommendation,
        configs,
        folders: snapshot.folders,
        portraits: snapshot.portraits,
      });
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const day = new Date().toISOString().slice(0, 10);
      link.href = url;
      link.download = `markperch-backup-${day}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status.textContent = t(
        "已导出无密钥备份（含 {0} 条目录说明）。",
        payload.portraits.length,
      );
    } catch (error) {
      status.textContent =
        error instanceof Error ? t(error.message) : t("导出失败，请重试。");
    } finally {
      exportBtn.disabled = false;
    }
  };

  importBtn.onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file) return;
    importBtn.disabled = true;
    status.textContent = "";
    try {
      if (file.size > MAX_BACKUP_BYTES) throw Error("备份文件过大");
      const backup = parseBackupPayload(await file.text());
      const scope = await rpc<{
        folders: Folder[];
        settings: RecommendationSettings;
      }>({ type: "learning-scope-get" });
      const mergeExcluded = (local: string[]) => {
        const merged = [
          ...new Set([...local, ...backup.recommendation.excludedOrigins]),
        ];
        if (merged.length > 500) throw Error("合并后 AI 排除网站超过 500 个。");
        return merged;
      };
      mergeExcluded(scope.settings.excludedOrigins);
      const targetFolders = scope.folders;
      const existingIgnored = scope.settings.ignoredFolderIds ?? [];
      const ignored = resolveUniqueFoldersByPath(
        targetFolders,
        backup.recommendation.ignoredFolderPaths,
      );
      const unresolvedIgnoredCount =
        ignored.unresolvedPaths.length +
        backup.recommendation.unresolvedIgnoredCount;
      const effectiveIgnored = [
        ...new Set([...existingIgnored, ...ignored.matchedIds]),
      ];
      if (effectiveIgnored.length > 5000)
        throw Error("合并后 AI 排除目录超过 5000 个。");
      await saveTheme(backup.theme);
      await saveLanguage(backup.language);
      const currentEntry = await rpc<LocalSettings>({ type: "settings-get" });
      const pins = resolveUniqueFoldersByPath(
        targetFolders,
        backup.entry.pinnedFolderPaths,
        { writableOnly: true },
      );
      let otherUnresolvedCount = pins.unresolvedPaths.length;
      await rpc({
        type: "settings-set",
        enabled: currentEntry.enabled,
        hiddenOrigins: backup.entry.hiddenOrigins,
        pinnedFolderIds: pins.matchedIds,
        ...(backup.entry.autoCloseAfterSave !== undefined
          ? { autoCloseAfterSave: backup.entry.autoCloseAfterSave }
          : {}),
      });

      if (effectiveIgnored.length > new Set(existingIgnored).size) {
        await rpc({
          type: "learning-scope-set",
          ignoredFolderIds: effectiveIgnored,
          expectedRevision: scope.settings.revision,
        });
      }

      let configs = await rpc<PublicConfig[]>({ type: "ai-get" });
      let restoredRoutes = 0;
      let routesNeedingKey = 0;
      let preservedRoutes = 0;
      for (const route of backup.routing) {
        if (!route.model.trim() || !route.endpoint.trim()) continue;
        const existing = configs.find((c) => c.capability === route.capability);
        const sameRoute =
          !!existing &&
          existing.provider === route.provider &&
          resolveProtocol(existing) === resolveProtocol(route) &&
          existing.endpoint === route.endpoint &&
          existing.model === route.model &&
          existing.dimensions === route.dimensions &&
          Boolean(existing.noAuth) === Boolean(route.noAuth);
        if (sameRoute) {
          restoredRoutes++;
          if (!existing.hasCredential) routesNeedingKey++;
          continue;
        }
        // Default-preserve any working credentialed route when the imported route
        // would invalidate or delete its stored API key in the local Vault.
        const wouldDropCredential =
          !!existing?.hasCredential &&
          (existing.provider !== route.provider ||
            existing.endpoint !== route.endpoint ||
            Boolean(existing.noAuth) !== Boolean(route.noAuth));
        if (wouldDropCredential) {
          preservedRoutes++;
          continue;
        }
        const reuseProfileId =
          existing?.profileId &&
          existing.provider === route.provider &&
          existing.endpoint === route.endpoint
            ? existing.profileId
            : undefined;
        try {
          configs = await rpc<PublicConfig[]>({
            type: "ai-save",
            config: {
              capability: route.capability,
              provider: route.provider,
              ...(route.protocol ? { protocol: route.protocol } : {}),
              endpoint: route.endpoint,
              model: route.model,
              ...(route.dimensions !== undefined
                ? { dimensions: route.dimensions }
                : {}),
              ...(route.noAuth ? { noAuth: true } : {}),
              ...(reuseProfileId ? { profileId: reuseProfileId } : {}),
              expectedRevision: existing?.revision ?? 0,
            },
          });
          restoredRoutes++;
          const saved = configs.find((c) => c.capability === route.capability);
          if (saved && !saved.hasCredential) routesNeedingKey++;
        } catch {
          /* Skip invalid/conflicting route without aborting the rest of the backup. */
        }
      }

      const currentRec = await rpc<RecommendationSettings>({
        type: "recommendation-settings-get",
      });
      const activeJev = configs.find((c) => c.capability === "jev");
      const keepRecEnabled = currentRec.enabled && !!activeJev?.hasCredential;
      const effectiveExcluded = mergeExcluded(currentRec.excludedOrigins);
      await rpc({
        type: "recommendation-settings-set",
        expectedRevision: currentRec.revision,
        enabled: keepRecEnabled,
        strategy: backup.recommendation.strategy,
        excludedOrigins: effectiveExcluded,
        ...(backup.recommendation.portraitFreshness !== undefined
          ? { portraitFreshness: backup.recommendation.portraitFreshness }
          : {}),
        ...(backup.recommendation.semanticSkipFolderLimit !== undefined
          ? {
              semanticSkipFolderLimit:
                backup.recommendation.semanticSkipFolderLimit,
            }
          : {}),
        ...(backup.recommendation.semanticTimeoutMs !== undefined
          ? { semanticTimeoutMs: backup.recommendation.semanticTimeoutMs }
          : {}),
      });

      let activePortraits = 0;
      let portraitsNeedingReview = 0;
      let preservedPortraits = 0;
      if (backup.portraits.length) {
        const applied = await rpc<{
          activePortraits: number;
          portraitsNeedingReview: number;
          preservedPortraits: number;
          unresolvedPaths?: string[];
        }>({
          type: "backup-apply-portraits",
          portraits: backup.portraits,
        });
        activePortraits = applied.activePortraits;
        portraitsNeedingReview = applied.portraitsNeedingReview;
        preservedPortraits = applied.preservedPortraits;
        otherUnresolvedCount += applied.unresolvedPaths?.length ?? 0;
      }

      const parts = [
        t(
          "已导入备份（生效 {0} 条目录说明，恢复 {1} 项模型路由，不含 API Key）。",
          activePortraits,
          restoredRoutes,
        ),
      ];
      if (preservedRoutes > 0)
        parts.push(
          t("保留了本机 {0} 项已配置凭据的模型路由。", preservedRoutes),
        );
      if (routesNeedingKey > 0)
        parts.push(
          t("有 {0} 项模型路由需补填 API Key 后启用。", routesNeedingKey),
        );
      if (preservedPortraits > 0)
        parts.push(
          t("保留了本机 {0} 条较新且有效的目录说明。", preservedPortraits),
        );
      if (portraitsNeedingReview > 0)
        parts.push(
          t(
            "有 {0} 条目录说明因目录内容或模型变化需在“目录说明”页确认或重新生成。",
            portraitsNeedingReview,
          ),
        );
      if (unresolvedIgnoredCount > 0)
        parts.push(
          t(
            "有 {0} 个排除目录未能按路径唯一匹配，请在“隐私与排除范围”手动核对。",
            unresolvedIgnoredCount,
          ),
        );
      if (otherUnresolvedCount > 0)
        parts.push(
          t(
            "另有 {0} 项目录路径未能在当前配置唯一匹配，已跳过。",
            otherUnresolvedCount,
          ),
        );
      parts.push(t("刷新页面后所有选项将更新。"));
      status.textContent = parts.join(" ");
    } catch (error) {
      status.textContent =
        error instanceof Error
          ? t(error.message)
          : t("导入失败，请检查文件格式。");
    } finally {
      importBtn.disabled = false;
    }
  };
}
