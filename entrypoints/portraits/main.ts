import { initializeLanguage } from "../../src/i18n";
import { getLanguage } from "../../src/i18n/core";
import { t } from "../../src/i18n/index";
import { initializeTheme } from "../../src/ui/theme";
import { icon } from "../../src/ui/icons";
import { rpc } from "../../src/ui/rpc";
import "../../src/ui/styles/tokens.css";
import "../../src/ui/styles/base.css";
import "../../src/ui/styles/portraits.css";
import type { Bookmark } from "../../src/contracts/domain";
import { Database } from "../../src/storage/database";
import { CredentialDatabase, Vault } from "../../src/credentials/vault";
import { createWriteCoordinator } from "../../src/bookmarks/write-coordinator";
import { Providers } from "../../src/providers/client";
import { createTransport } from "../../src/providers/transport";
import {
  ServiceError,
  codeOf,
  errorText,
  type ErrorCode,
} from "../../src/providers/config";
import {
  portraitInput,
  type PortraitInput,
  type PortraitNeighborContext,
} from "../../src/portraits/evidence";
import type { Portrait } from "../../src/portraits/model";
import { buildPortrait } from "../../src/portraits/builder";
import { fetchSnippet } from "../../src/portraits/page";
import {
  evaluatePortraitUsability,
  portraitModelRevision,
  publishPortrait,
  resolvePortraitModelConfig,
  type PortraitRecord,
} from "../../src/portraits/store";
import { recommendationSettings } from "../../src/recommendation/chrome-port";
import {
  DEFAULT_PORTRAIT_FRESHNESS,
  excluded,
  type PortraitFreshness,
} from "../../src/recommendation/types";
import { learningFolders } from "../../src/bookmarks/learning-scope";

type FilterKind = "all" | "ready" | "review" | "pending";

type RowEntry = {
  input: PortraitInput;
  record?: PortraitRecord;
  exactValid: boolean;
  softStale: boolean;
  usable: boolean;
  needsReview: boolean;
};

type CardController = {
  folderId: string;
  patch: (entry: RowEntry) => void;
};

async function notifyPortrait(folderId?: string): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return;
  try {
    await rpc({
      type: "portrait-notify",
      ...(folderId ? { folderId } : {}),
    });
  } catch {
    /* Best-effort cache/index notification; portrait is already persisted in IDB. */
  }
}

async function start() {
  await Promise.all([initializeLanguage(), initializeTheme()]);

  function portraitText(p: Portrait): string {
    const lines = [t("用途：{0}", p.purpose)];
    const includes = p.includes.map((s) => s.trim()).filter(Boolean);
    if (includes.length) lines.push(t("收录：{0}", includes.join("; ")));
    const excludes = p.excludes.map((s) => s.trim()).filter(Boolean);
    if (excludes.length) lines.push(t("不收录：{0}", excludes.join("; ")));
    const distinctions = p.distinctions.map((s) => s.trim()).filter(Boolean);
    if (distinctions.length)
      lines.push(t("相邻目录区别：{0}", distinctions.join("; ")));
    const text = lines.join("\n");
    return p.needsMore
      ? text + t("\n说明已生成，目录用途仍需确认；不是生成失败。")
      : text;
  }

  const db = new Database(),
    vault = new Vault(new CredentialDatabase(), createWriteCoordinator());
  const permitted = (origin: string) =>
    chrome.permissions.contains({ origins: [`${origin}/*`] });
  const providers = new Providers(createTransport(vault, permitted));
  const button = (id: string) =>
    document.getElementById(id) as HTMLButtonElement;
  const state = document.getElementById("state")!,
    results = document.getElementById("results")!,
    usage = document.getElementById("usage")!,
    progress = document.getElementById("progress")!,
    timing = document.getElementById("timing")!,
    searchInput = document.getElementById(
      "portrait-search",
    ) as HTMLInputElement | null,
    filterRoot = document.getElementById("portrait-filters"),
    paginationRoot = document.getElementById("portrait-pagination");

  let filter: FilterKind = "all";
  let pageSize = 30;
  let lastInputs: PortraitInput[] = [];
  let currentModelRev = 0;
  let currentFreshness: PortraitFreshness = DEFAULT_PORTRAIT_FRESHNESS;
  let renderSeq = 0;
  let batchUpdateSeq = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const stopTimer = () => {
    clearInterval(timer);
    timer = undefined;
  };
  let controller: AbortController | undefined;
  let singlePermissionPending = false;
  let serviceOrigin: string | undefined;
  const cardControllers = new WeakMap<HTMLDetailsElement, CardController>();
  const setRegenButtonsDisabled = (disabled: boolean) => {
    for (const b of results.querySelectorAll<HTMLButtonElement>(
      ".portrait-regen-btn",
    ))
      b.disabled = disabled;
  };

  const filterDefs: { kind: FilterKind; label: string }[] = [
    { kind: "all", label: t("全部") },
    { kind: "ready", label: t("已生成") },
    { kind: "review", label: t("需确认") },
    { kind: "pending", label: t("待生成") },
  ];
  const filterButtons = new Map<FilterKind, HTMLButtonElement>();
  if (filterRoot) {
    for (const def of filterDefs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "filter-pill";
      btn.textContent = def.label;
      btn.setAttribute("aria-pressed", String(def.kind === filter));
      btn.onclick = () => {
        filter = def.kind;
        pageSize = 30;
        for (const [k, b] of filterButtons)
          b.setAttribute("aria-pressed", String(k === filter));
        void render(lastInputs.length ? lastInputs : undefined).catch(
          handleRenderError,
        );
      };
      filterButtons.set(def.kind, btn);
      filterRoot.append(btn);
    }
  }
  searchInput?.addEventListener("input", () => {
    pageSize = 30;
    void render(lastInputs.length ? lastInputs : undefined).catch(
      handleRenderError,
    );
  });

  async function snapshot() {
    const [textCfg, jevCfg, listed] = await Promise.all([
      vault.config("text"),
      vault.config("jev"),
      vault.list(),
    ]);
    const config = resolvePortraitModelConfig(textCfg, jevCfg);
    if (!config) throw new ServiceError("configuration");
    if (!listed.find((c) => c.capability === config.capability)?.hasCredential)
      throw new ServiceError("credentials");
    serviceOrigin = new URL(config.endpoint).origin;
    currentModelRev = portraitModelRevision(config);
    const settings = await recommendationSettings();
    currentFreshness = settings.portraitFreshness ?? DEFAULT_PORTRAIT_FRESHNESS;
    const revision = (await db.meta.get("treeRevision"))?.value ?? 0;
    const [folders, bookmarks, portraitRecords] = await Promise.all([
      db.folders.toArray(),
      db.bookmarks.toArray(),
      db.portraits.toArray(),
    ]);
    const bookmarksByFolder = new Map<string, Bookmark[]>();
    for (const bookmark of bookmarks) {
      const list = bookmarksByFolder.get(bookmark.parentId);
      if (list) list.push(bookmark);
      else bookmarksByFolder.set(bookmark.parentId, [bookmark]);
    }
    const candidateFolders = learningFolders(
      folders,
      settings.ignoredFolderIds,
    ).filter((f) => f.canAddChildren);
    const neighborContext: PortraitNeighborContext = {
      bookmarksByFolder,
    };
    const rawInputs = await Promise.all(
      candidateFolders.map((f) =>
        portraitInput(
          f,
          folders,
          bookmarksByFolder.get(f.id) ?? [],
          settings.excludedOrigins,
          currentModelRev,
          settings.ignoredFolderIds,
          neighborContext,
        ),
      ),
    );
    const inputs = rawInputs.filter((input) => input.titles.length > 0);
    const check = async () => {
      const [latestText, latestJev] = await Promise.all([
        vault.config("text"),
        vault.config("jev"),
      ]);
      const latestConfig = resolvePortraitModelConfig(latestText, latestJev);
      if (
        (await db.meta.get("treeRevision"))?.value !== revision ||
        !latestConfig ||
        latestConfig.capability !== config.capability ||
        latestConfig.revision !== config.revision ||
        (await recommendationSettings()).revision !== settings.revision
      )
        throw new ServiceError("conflict");
    };
    await check();
    lastInputs = inputs;
    const read = (title: string, url: string, signal: AbortSignal) =>
      fetchSnippet(title, url, signal, async (origin) => {
        if (!(await permitted(origin))) return false;
        await check();
        return !excluded(origin, settings.excludedOrigins);
      });
    return { inputs, config, check, read, records: portraitRecords };
  }

  function evaluateEntry(
    input: PortraitInput,
    record?: PortraitRecord,
  ): RowEntry {
    const { exactValid, softStale, usable } = evaluatePortraitUsability(
      record,
      input,
      currentModelRev,
      currentFreshness,
    );
    const needsReview = usable && !!record?.portrait?.needsMore;
    return { input, record, exactValid, softStale, usable, needsReview };
  }

  function matchesEntry(entry: RowEntry, query: string): boolean {
    if (filter === "ready" && !entry.usable) return false;
    if (filter === "review" && !entry.needsReview) return false;
    if (filter === "pending" && entry.usable) return false;
    if (query) {
      const haystack =
        `${entry.input.folder.path} ${entry.record?.portrait?.purpose ?? ""} ${(entry.record?.portrait?.includes ?? []).join(" ")} ${(entry.record?.portrait?.distinctions ?? []).join(" ")}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  }

  function renderUsage(records: Iterable<PortraitRecord>) {
    let input = 0;
    let output = 0;
    let requests = 0;
    let measured = 0;
    for (const r of records) {
      input += r.usage.input;
      output += r.usage.output;
      requests += r.usage.requests;
      measured += r.usage.measured;
    }
    usage.textContent = t(
      "模型用量（tokens，计费单位）：输入 {0} / 输出 {1}；请求 {2}，已返回用量 {3}。未返回用量的请求也可能计费。",
      input,
      output,
      requests,
      measured,
    );
  }

  function findCard(folderId: string): HTMLDetailsElement | undefined {
    for (const child of results.children) {
      if (
        child instanceof HTMLDetailsElement &&
        child.dataset.folderId === folderId
      ) {
        return child;
      }
    }
    return undefined;
  }

  function createCard(initialEntry: RowEntry): HTMLDetailsElement {
    let currentEntry = initialEntry;
    const section = document.createElement("details");
    section.className = "portrait-card";
    section.dataset.folderId = initialEntry.input.folder.id;

    const title = document.createElement("summary");
    const titleSpan = document.createElement("span");
    titleSpan.className = "portrait-card-title";
    const staleBadge = document.createElement("span");
    staleBadge.className = "portrait-stale-badge";
    staleBadge.textContent = t("略有变化 · 沿用中（可按需刷新）");
    title.append(titleSpan);

    const body = document.createElement("p");
    body.className = "portrait-body";

    const rowActions = document.createElement("div");
    rowActions.className = "actions";
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "quiet";
    editBtn.append(
      icon("edit", 13),
      document.createTextNode(t("编辑用途说明")),
    );
    const regenBtn = document.createElement("button");
    regenBtn.type = "button";
    regenBtn.className = "quiet portrait-regen-btn";
    const regenLabel = document.createTextNode("");
    regenBtn.append(icon("refresh", 13), regenLabel);
    regenBtn.onclick = () => requestAndRunSingle(currentEntry.input.folder.id);
    rowActions.append(editBtn, regenBtn);

    const editForm = document.createElement("div");
    editForm.className = "portrait-edit-form";
    editForm.hidden = true;
    const purposeField = document.createElement("textarea");
    purposeField.rows = 2;
    purposeField.maxLength = 240;
    const includesField = document.createElement("input");
    includesField.maxLength = 400;
    includesField.placeholder = t("多个主题用分号分隔");
    const distinctionsField = document.createElement("input");
    distinctionsField.maxLength = 300;
    distinctionsField.placeholder = t("与相邻目录的区别，分号分隔（可选）");
    const wrapField = (labelText: string, control: HTMLElement) => {
      const l = document.createElement("label");
      l.textContent = labelText;
      l.append(control);
      return l;
    };
    const formActions = document.createElement("div");
    formActions.className = "actions";
    const saveEditBtn = document.createElement("button");
    saveEditBtn.type = "button";
    saveEditBtn.className = "primary";
    saveEditBtn.textContent = t("保存说明");
    const cancelEditBtn = document.createElement("button");
    cancelEditBtn.type = "button";
    cancelEditBtn.textContent = t("取消");
    cancelEditBtn.onclick = () => {
      editForm.hidden = true;
    };
    const editStatus = document.createElement("p");
    editStatus.className = "muted";
    editStatus.setAttribute("role", "status");
    saveEditBtn.onclick = async () => {
      const purpose = purposeField.value.trim();
      if (!purpose) {
        editStatus.textContent = t("用途说明不能为空。");
        return;
      }
      saveEditBtn.disabled = true;
      try {
        const { input, record: r } = currentEntry;
        const splitList = (raw: string, max: number) =>
          raw
            .split(/[;；\n]/)
            .map((s) => s.trim().slice(0, 100))
            .filter(Boolean)
            .slice(0, max);
        const nextPortrait: Portrait = {
          purpose: purpose.slice(0, 240),
          includes: splitList(includesField.value, 4),
          excludes: r?.portrait?.excludes ?? [],
          distinctions: splitList(distinctionsField.value, 3),
          needsMore: false,
        };
        const nextRecord: PortraitRecord = {
          ...(r ?? {
            folderId: input.folder.id,
            sourceHash: input.sourceHash,
            modelRevision: currentModelRev,
            status: "ready" as const,
            step: 1 as const,
            titleCount: input.titles.length,
            pagesRead: 0,
            pagesAvailable: 0,
            usage: { requests: 0, measured: 0, input: 0, output: 0 },
          }),
          sourceHash: input.sourceHash,
          structuralHash: input.structuralHash,
          neighborHash: input.neighborHash,
          baselineBookmarkIds: input.bookmarkIds,
          titleCount: input.titles.length,
          modelRevision: currentModelRev,
          status: "ready",
          portrait: nextPortrait,
          draft: undefined,
          errorCode: undefined,
          errorReason: undefined,
          expansionSkipped: undefined,
          updatedAt: Date.now(),
        };
        await publishPortrait(db, nextRecord);
        batchUpdateSeq++;
        await notifyPortrait(input.folder.id);
        editForm.hidden = true;
        void render().catch(handleRenderError);
      } catch {
        editStatus.textContent = t("保存失败，请重试。");
      } finally {
        saveEditBtn.disabled = false;
      }
    };
    formActions.append(saveEditBtn, cancelEditBtn);
    editForm.append(
      wrapField(t("目录用途"), purposeField),
      wrapField(t("收录范围"), includesField),
      wrapField(t("相邻目录区别"), distinctionsField),
      formActions,
      editStatus,
    );
    editBtn.onclick = () => {
      editForm.hidden = !editForm.hidden;
      if (!editForm.hidden) purposeField.focus();
    };

    section.append(title, body, rowActions, editForm);

    const patch = (entry: RowEntry) => {
      currentEntry = entry;
      const { input, record: r, usable, softStale } = entry;
      section.dataset.folderId = input.folder.id;
      titleSpan.textContent = r
        ? `${input.folder.path} · ${usable ? (r.portrait?.needsMore ? t("已生成 · 需确认") : t("已生成")) : t("待更新 / 未完成")} · ${t("正文 {0}/{1}", r.pagesAvailable, r.pagesRead)}`
        : `${input.folder.path} · ${t("待生成")} · ${t("{0} 条标题", input.titles.length)}`;
      if (softStale) {
        staleBadge.textContent = t("略有变化 · 沿用中（可按需刷新）");
        if (staleBadge.parentNode !== title) title.append(staleBadge);
      } else if (staleBadge.parentNode === title) {
        staleBadge.remove();
      }

      let bodyText = r
        ? t(
            "{0} 条收藏标题 · 尝试读取 {1} 个网页 · 读到正文 {2} 个\n{3}",
            r.titleCount,
            r.pagesRead,
            r.pagesAvailable,
            r.portrait
              ? portraitText(r.portrait)
              : r.errorCode
                ? t(
                    "上次未完成：{0}；请主动继续。",
                    t(
                      r.errorReason ??
                        errorText[
                          Object.hasOwn(errorText, r.errorCode)
                            ? (r.errorCode as ErrorCode)
                            : "invalid-response"
                        ],
                    ),
                  )
                : t("处理中或已暂停。"),
          )
        : t("尚未生成目录说明，可点击下方按钮单独生成或手动填写用途说明。");
      if (r?.portrait && r.pagesAvailable === 0)
        bodyText +=
          "\n" +
          t("未读到可用正文；说明根据目录名称和收藏标题生成，不代表生成失败。");
      if (r?.expansionSkipped === "no-new-content")
        bodyText +=
          "\n" + t("补读没有新正文，已保留已有说明，本次未再请求模型。");
      body.textContent = bodyText;

      regenBtn.disabled = !!controller || singlePermissionPending;
      regenLabel.textContent = r
        ? t("重新生成（可能收费）")
        : t("单独生成（可能收费）");

      if (editForm.hidden) {
        purposeField.value = r?.portrait?.purpose ?? "";
        includesField.value = (r?.portrait?.includes ?? []).join("; ");
        distinctionsField.value = (r?.portrait?.distinctions ?? []).join("; ");
        editStatus.textContent = "";
      }
    };

    cardControllers.set(section, {
      folderId: initialEntry.input.folder.id,
      patch,
    });
    patch(initialEntry);
    return section;
  }

  function reconcileResults(visible: RowEntry[]) {
    const existingCards = new Map<string, HTMLDetailsElement>();
    for (const child of Array.from(results.children)) {
      if (child instanceof HTMLDetailsElement && child.dataset.folderId) {
        existingCards.set(child.dataset.folderId, child);
      } else {
        child.remove();
      }
    }
    const desiredIds = new Set(visible.map((e) => e.input.folder.id));
    for (const [id, card] of existingCards) {
      if (!desiredIds.has(id)) {
        card.remove();
        existingCards.delete(id);
      }
    }
    let cursor: ChildNode | null = results.firstChild;
    for (const entry of visible) {
      const folderId = entry.input.folder.id;
      let card = existingCards.get(folderId);
      if (card) {
        cardControllers.get(card)?.patch(entry);
      } else {
        card = createCard(entry);
      }
      if (card !== cursor) {
        results.insertBefore(card, cursor);
      } else {
        cursor = cursor.nextSibling;
      }
    }
  }

  async function updateBatchCard(
    input: PortraitInput,
    allInputs: PortraitInput[],
    recordByFolder: Map<string, PortraitRecord>,
  ) {
    batchUpdateSeq++;
    const record = await db.portraits.get(input.folder.id);
    if (record) recordByFolder.set(input.folder.id, record);
    else recordByFolder.delete(input.folder.id);
    renderUsage(recordByFolder.values());
    const entry = evaluateEntry(input, record);
    const query = (searchInput?.value ?? "").trim().toLowerCase();
    const matches = matchesEntry(entry, query);
    const existing = findCard(input.folder.id);
    if (existing) {
      if (matches) cardControllers.get(existing)?.patch(entry);
      else existing.remove();
    } else if (matches) {
      results.prepend(createCard(entry));
    }
    if (paginationRoot) {
      const totalMatched = allInputs.filter((item) =>
        matchesEntry(
          evaluateEntry(item, recordByFolder.get(item.folder.id)),
          query,
        ),
      ).length;
      const shownCount = results.querySelectorAll(
        "details.portrait-card",
      ).length;
      paginationRoot.replaceChildren();
      if (totalMatched > shownCount) {
        const loadMore = document.createElement("button");
        loadMore.type = "button";
        loadMore.textContent = t(
          "加载更多（已显示 {0}/{1}）",
          shownCount,
          totalMatched,
        );
        loadMore.onclick = () => {
          pageSize += 30;
          void render(allInputs).catch(handleRenderError);
        };
        paginationRoot.append(loadMore);
      } else if (totalMatched === 0 && (query || filter !== "all")) {
        const empty = document.createElement("p");
        empty.className = "muted";
        empty.textContent = t("当前筛选条件下没有匹配的目录。");
        paginationRoot.append(empty);
      }
    }
  }

  async function runSingle(folderId: string) {
    await navigator.locks.request(
      "markperch-portraits",
      { ifAvailable: true },
      async (lock) => {
        if (!lock) {
          state.textContent = t(
            "另一个目录说明页面正在处理，请在那里查看进度。",
          );
          return;
        }
        controller = new AbortController();
        const signal = controller.signal;
        button("start").disabled = true;
        button("stop").disabled = false;
        setRegenButtonsDisabled(true);
        let done = 0;
        const startedAt = Date.now();
        const showTiming = (completedCount = done) => {
          timing.textContent = t(
            "已完成 {0}/{1} 个目录 · 已用 {2} 秒",
            completedCount,
            1,
            Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
          );
        };
        progress.hidden = false;
        timing.hidden = false;
        showTiming(0);
        timer = setInterval(() => showTiming(done), 1000);
        try {
          const { inputs, config, check, read } = await snapshot();
          const input = inputs.find((i) => i.folder.id === folderId);
          if (!input) {
            state.textContent = t("未找到该目录，可能已移动或删除。");
            return;
          }
          state.textContent = t("处理 {0}/{1}：{2}", 1, 1, input.folder.path);
          await buildPortrait(
            db,
            providers,
            config,
            input,
            {
              check,
              force: true,
              language: getLanguage(),
              onProgress: (event) => {
                progress.textContent =
                  event.stage === "reading"
                    ? t(
                        "读取网页（第 {0} 批）：{1}/{2}；读不到时使用收藏标题。",
                        event.step,
                        event.completed,
                        event.total,
                      )
                    : event.stage === "requesting"
                      ? t("等待模型返回（第 {0} 次）…", event.step)
                      : t("正在保存目录说明…");
              },
              read,
            },
            signal,
          );
          batchUpdateSeq++;
          done = 1;
          showTiming(1);
          await notifyPortrait(input.folder.id);
          await render();
          state.textContent = t(
            "已重新生成“{0}”的目录说明。",
            input.folder.path,
          );
        } catch (error) {
          batchUpdateSeq++;
          state.textContent = signal.aborted
            ? t(
                "已停止，完成的目录说明已保留。继续可能重发上次未完成的模型请求。",
              )
            : t(
                "已停止：{0} 已完成目录说明保留。",
                t(errorText[codeOf(error)]),
              );
        } finally {
          stopTimer();
          showTiming(done);
          progress.textContent = "";
          progress.hidden = true;
          controller = undefined;
          button("start").disabled = false;
          button("stop").disabled = true;
          setRegenButtonsDisabled(singlePermissionPending);
        }
      },
    );
  }

  function requestAndRunSingle(folderId: string) {
    if (controller || singlePermissionPending || !serviceOrigin) return;
    let permission: Promise<boolean>;
    try {
      permission = chrome.permissions.request({
        origins: [`${serviceOrigin}/*`],
      });
    } catch {
      state.textContent = t(errorText.permission);
      return;
    }
    singlePermissionPending = true;
    setRegenButtonsDisabled(true);
    void permission
      .then((allowed) => {
        if (!allowed) {
          state.textContent = t(errorText.permission);
          return;
        }
        return runSingle(folderId);
      })
      .catch(() => {
        state.textContent = t("暂时无法开始，请重新打开本页。");
      })
      .finally(() => {
        singlePermissionPending = false;
        if (!controller) setRegenButtonsDisabled(false);
      });
  }

  async function render(knownInputs?: PortraitInput[]) {
    const seq = ++renderSeq;
    const wasRunning = !!controller;
    let seenBatchSeq = batchUpdateSeq;
    let inputs: PortraitInput[];
    let records: PortraitRecord[];
    if (knownInputs) {
      inputs = knownInputs;
      records = await db.portraits.toArray();
    } else {
      const snap = await snapshot();
      if (seq !== renderSeq) return;
      inputs = snap.inputs;
      records = snap.records;
    }
    if (seq !== renderSeq) return;
    while (batchUpdateSeq !== seenBatchSeq) {
      seenBatchSeq = batchUpdateSeq;
      records = await db.portraits.toArray();
      if (seq !== renderSeq) return;
    }
    lastInputs = inputs;
    const recordByFolder = new Map(records.map((r) => [r.folderId, r]));
    const evaluated = inputs.map((input) =>
      evaluateEntry(input, recordByFolder.get(input.folder.id)),
    );
    const usableCount = evaluated.filter((e) => e.usable).length;
    if (!controller && !wasRunning)
      state.textContent = t(
        "共 {0} 个目录；说明可用 {1} 个，待生成或更新 {2} 个。",
        inputs.length,
        usableCount,
        inputs.length - usableCount,
      );
    renderUsage(records);

    const query = (searchInput?.value ?? "").trim().toLowerCase();
    const entries = evaluated.filter((entry) => matchesEntry(entry, query));
    entries.sort(
      (a, b) =>
        (b.record?.updatedAt ?? 0) - (a.record?.updatedAt ?? 0) ||
        a.input.folder.path.localeCompare(b.input.folder.path),
    );

    const visible = entries.slice(0, pageSize);
    reconcileResults(visible);

    if (paginationRoot) {
      paginationRoot.replaceChildren();
      if (entries.length > visible.length) {
        const loadMore = document.createElement("button");
        loadMore.type = "button";
        loadMore.textContent = t(
          "加载更多（已显示 {0}/{1}）",
          visible.length,
          entries.length,
        );
        loadMore.onclick = () => {
          pageSize += 30;
          void render(inputs).catch(handleRenderError);
        };
        paginationRoot.append(loadMore);
      } else if (entries.length === 0 && (query || filter !== "all")) {
        const empty = document.createElement("p");
        empty.className = "muted";
        empty.textContent = t("当前筛选条件下没有匹配的目录。");
        paginationRoot.append(empty);
      }
    }
  }

  async function run(limit: number) {
    await navigator.locks.request(
      "markperch-portraits",
      { ifAvailable: true },
      async (lock) => {
        if (!lock) {
          state.textContent = t(
            "另一个目录说明页面正在处理，请在那里查看进度。",
          );
          return;
        }
        controller = new AbortController();
        const signal = controller.signal;
        button("start").disabled = true;
        button("stop").disabled = false;
        setRegenButtonsDisabled(true);
        let completed = 0,
          total = 0;
        const startedAt = Date.now();
        const showTiming = () => {
          timing.textContent = t(
            "已完成 {0}/{1} 个目录 · 已用 {2} 秒",
            completed,
            total,
            Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
          );
        };
        state.textContent = t("正在读取目录…");
        progress.hidden = false;
        timing.hidden = false;
        progress.textContent = t("正在读取目录…");
        showTiming();
        timer = setInterval(showTiming, 1000);
        try {
          const { inputs, config, check, read, records } = await snapshot();
          const recordByFolder = new Map(records.map((r) => [r.folderId, r]));
          const pending = inputs
            .filter(
              (i) => !evaluateEntry(i, recordByFolder.get(i.folder.id)).usable,
            )
            .slice(0, limit);
          total = pending.length;
          showTiming();
          for (let n = 0; n < pending.length; n++) {
            signal.throwIfAborted();
            const input = pending[n]!;
            state.textContent = t(
              "处理 {0}/{1}：{2}",
              n + 1,
              pending.length,
              input.folder.path,
            );
            await buildPortrait(
              db,
              providers,
              config,
              input,
              {
                check,
                language: getLanguage(),
                onProgress: (event) => {
                  progress.textContent =
                    event.stage === "reading"
                      ? t(
                          "读取网页（第 {0} 批）：{1}/{2}；读不到时使用收藏标题。",
                          event.step,
                          event.completed,
                          event.total,
                        )
                      : event.stage === "requesting"
                        ? t("等待模型返回（第 {0} 次）…", event.step)
                        : t("正在保存目录说明…");
                },
                read,
              },
              signal,
            );
            completed++;
            showTiming();
            await updateBatchCard(input, inputs, recordByFolder);
          }
          state.textContent = t(
            "本次完成 {0} 个目录，说明已保存在本机。如已开启“参考收藏”，请回设置页点击“更新参考资料”更新。",
            pending.length,
          );
        } catch (error) {
          batchUpdateSeq++;
          state.textContent = signal.aborted
            ? t(
                "已停止，完成的目录说明已保留。继续可能重发上次未完成的模型请求。",
              )
            : t(
                "已停止：{0} 已完成目录说明保留。",
                t(errorText[codeOf(error)]),
              );
        } finally {
          stopTimer();
          showTiming();
          progress.textContent = "";
          progress.hidden = true;
          controller = undefined;
          button("start").disabled = false;
          button("stop").disabled = true;
          setRegenButtonsDisabled(singlePermissionPending);
          if (completed > 0) await notifyPortrait();
        }
      },
    );
  }
  button("start").onclick = () => {
    if (controller) return;
    const limit = Number(
      (document.getElementById("limit") as HTMLInputElement).value,
    );
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      state.textContent = t("请输入 1–1000 的目录数量。");
      return;
    }
    if (!serviceOrigin) return;
    // Request the selected service host directly in the click gesture.
    // Authorizing a host is free; no connection-test model request is needed.
    let permission: Promise<boolean>;
    try {
      permission = chrome.permissions.request({
        origins: [`${serviceOrigin}/*`],
      });
    } catch {
      state.textContent = t(errorText.permission);
      return;
    }
    button("start").disabled = true;
    void permission
      .then((allowed) => {
        if (!allowed) {
          state.textContent = t(errorText.permission);
          return;
        }
        return run(limit);
      })
      .catch(() => {
        state.textContent = t("暂时无法开始，请重新打开本页。");
      })
      .finally(() => {
        button("start").disabled = false;
      });
  };
  button("stop").onclick = () => controller?.abort();
  const handleRenderError = (error: unknown) => {
    const code = codeOf(error);
    if (code === "configuration" || code === "credentials") {
      button("start").disabled = true;
      state.textContent = t(
        "请先在设置页的“网页分析”中选择模型、填写 API Key 并保存，再返回这里生成目录说明。",
      );
      return;
    }
    button("start").disabled = !serviceOrigin || !!controller;
    if (!controller) state.textContent = t(errorText[code]);
  };
  button("refresh").onclick = () => {
    void render()
      .then(() => {
        button("start").disabled = !serviceOrigin || !!controller;
      })
      .catch(handleRenderError);
  };
  window.addEventListener("pagehide", () => {
    controller?.abort();
    stopTimer();
  });
  void render()
    .then(() => {
      button("start").disabled = !serviceOrigin || !!controller;
    })
    .catch(handleRenderError);
}
void start();
