import { t } from "../i18n/index";
import type { Folder } from "../contracts/domain";
import type { RecommendationSettings } from "../recommendation/types";
import { ignoredFolderSet } from "../bookmarks/learning-scope";
import { rpc } from "./rpc";

type ScopeSnapshot = { folders: Folder[]; settings: RecommendationSettings };

export function mountLearningScopeSettings(root: HTMLElement) {
  const section = document.createElement("details");
  section.className = "settings-details settings-group learning-scope";
  const title = document.createElement("summary");
  title.textContent = t("排除目录");
  const selectedCount = document.createElement("span");
  selectedCount.className = "settings-summary-meta";
  selectedCount.textContent = t("读取中");
  title.append(selectedCount);
  const disclosure = document.createElement("p");
  disclosure.textContent = t(
    "勾选你不希望 AI 使用的目录，子目录也会一起排除。它们不会出现在 AI 推荐中，仍可手动选择。点击“保存排除目录”生效。",
  );
  const search = document.createElement("input");
  search.type = "search";
  search.placeholder = t("搜索目录名称或完整路径");
  search.setAttribute("aria-label", t("搜索排除目录"));
  search.disabled = true;
  const selected = document.createElement("div");
  selected.className = "ignored-roots";
  const summary = document.createElement("p");
  const list = document.createElement("div");
  list.className = "scope-folder-list";
  list.setAttribute("aria-label", t("可排除的书签目录"));
  const save = document.createElement("button");
  save.type = "button";
  save.className = "primary";
  save.textContent = t("保存排除目录");
  save.disabled = true;
  const reload = document.createElement("button");
  reload.type = "button";
  reload.textContent = t("重新加载目录");
  const actions = document.createElement("div");
  actions.className = "actions";
  actions.append(save, reload);
  const note = document.createElement("p");
  note.className = "muted";
  note.textContent = t(
    "保存不收费。修改后，“参考收藏”需要更新参考资料；已发送的数据无法撤回。",
  );
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  section.append(
    title,
    disclosure,
    search,
    selected,
    summary,
    list,
    actions,
    note,
    status,
  );
  root.append(section);
  let snapshot: ScopeSnapshot | undefined;
  let roots = new Set<string>();
  let busy = false;
  const normalize = (s: string) => s.normalize("NFKC").toLowerCase().trim();
  function render() {
    if (!snapshot) return;
    selectedCount.textContent = t("已选 {0} 个目录", roots.size);
    const ignored = ignoredFolderSet(snapshot.folders, [...roots]);
    selected.replaceChildren();
    for (const id of roots) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "ignored-chip";
      const path =
        snapshot.folders.find((f) => f.id === id)?.path ?? t("已删除的目录");
      remove.textContent = t("{0} · 取消排除", path);
      remove.disabled = busy;
      remove.onclick = () => {
        roots.delete(id);
        render();
      };
      selected.append(remove);
    }
    const query = normalize(search.value);
    const matches = snapshot.folders.filter((f) =>
      normalize(f.path).includes(query),
    );
    summary.textContent = t(
      "已选 {0} 个目录，连同子目录共忽略 {1} 个。匹配 {2} 个目录{3}。",
      roots.size,
      snapshot.folders.filter((f) => ignored.has(f.id)).length,
      matches.length,
      matches.length > 100 ? t("，先显示 100 个，请搜索缩小范围") : "",
    );
    list.replaceChildren();
    for (const folder of matches.slice(0, 100)) {
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = folder.id;
      const inherited = ignored.has(folder.id) && !roots.has(folder.id);
      checkbox.checked = roots.has(folder.id) || inherited;
      checkbox.disabled = busy || inherited;
      checkbox.onchange = () => {
        if (checkbox.checked) roots.add(folder.id);
        else roots.delete(folder.id);
        render();
      };
      label.append(
        checkbox,
        folder.path + (inherited ? t("（随上级排除）") : ""),
      );
      list.append(label);
    }
    save.disabled = search.disabled = reload.disabled = busy;
  }
  async function load() {
    busy = true;
    save.disabled = search.disabled = reload.disabled = true;
    try {
      snapshot = await rpc<ScopeSnapshot>({ type: "learning-scope-get" });
      snapshot.folders.sort((a, b) => a.path.localeCompare(b.path, "zh"));
      roots = new Set(snapshot.settings.ignoredFolderIds ?? []);
      status.textContent = "";
    } catch {
      selectedCount.textContent = t("读取失败");
      status.textContent = t("目录读取失败，请点击重新加载。");
    } finally {
      busy = false;
      reload.disabled = false;
      render();
    }
  }
  search.oninput = render;
  reload.onclick = () => void load();
  save.onclick = async () => {
    if (!snapshot || busy) return;
    busy = true;
    render();
    try {
      snapshot = await rpc<ScopeSnapshot>({
        type: "learning-scope-set",
        ignoredFolderIds: [...roots],
        expectedRevision: snapshot.settings.revision,
      });
      roots = new Set(snapshot.settings.ignoredFolderIds ?? []);
      status.textContent = t("排除目录已保存，目录搜索会自动更新。");
    } catch (error) {
      status.textContent =
        error instanceof Error
          ? t(error.message)
          : t("保存失败，请重新加载后再试。");
    } finally {
      busy = false;
      render();
    }
  };
  void load();
}
