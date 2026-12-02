import { shouldSubmit } from "../../application/selection";

export type PanelKeyboardDeps = {
  shell: HTMLElement;
  searchInput: HTMLInputElement;
  newTitleInput: HTMLInputElement;
  aiRoot: HTMLElement;
  pinnedList: HTMLElement;
  results: HTMLElement;
  onClose: () => void;
  onSave: () => void;
  onCreateFolder: () => void;
  onClearSearch: () => void;
  onSearchEnter: () => void;
  onSelectRecommendationSlot: (index: number) => boolean;
};

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const uaDataPlatform = (
    navigator as Navigator & { userAgentData?: { platform?: string } }
  ).userAgentData?.platform;
  const source =
    uaDataPlatform || navigator.platform || navigator.userAgent || "";
  return /mac|iphone|ipad|ipod/i.test(source);
}

export function formatConfirmShortcut(mac = isMacPlatform()): string {
  return mac ? "⌘↵" : "Ctrl+↵";
}

export function formatSlotShortcut(
  slot: number,
  mac = isMacPlatform(),
): string {
  return mac ? `⌥${slot}` : `Alt+${slot}`;
}

export function attachPanelKeyboard(deps: PanelKeyboardDeps): () => void {
  let composing = false;

  const onCompositionStart = () => {
    if (!deps.shell.isConnected) return;
    composing = true;
  };
  const onCompositionEnd = () => {
    if (!deps.shell.isConnected) return;
    composing = false;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (!deps.shell.isConnected || composing || event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (event.target === deps.searchInput && deps.searchInput.value) {
        deps.onClearSearch();
      } else {
        deps.onClose();
      }
      return;
    }
    if (event.key === "Enter" && event.repeat) {
      event.preventDefault();
      return;
    }
    const target = event.target as HTMLElement | null;
    const isTextField =
      target?.tagName === "INPUT" || target?.tagName === "TEXTAREA";
    // Alt/Option+1..4 anywhere (including macOS dead-key Option symbols via event.code) or 1..4 outside text fields.
    const slot = /^[1-4]$/.test(event.key)
      ? Number(event.key)
      : event.altKey && /^Digit[1-4]$/.test(event.code)
        ? Number(event.code.slice(5))
        : 0;
    if (
      slot > 0 &&
      !event.ctrlKey &&
      !event.metaKey &&
      (event.altKey || !isTextField)
    ) {
      if (deps.onSelectRecommendationSlot(slot - 1)) {
        event.preventDefault();
        return;
      }
    }
    if (
      event.key === "Enter" &&
      (event.metaKey || event.ctrlKey) &&
      target !== deps.newTitleInput
    ) {
      event.preventDefault();
      deps.onSave();
      return;
    }
    if (
      event.key === "Enter" &&
      target === deps.newTitleInput &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      deps.onCreateFolder();
      return;
    }
    const rows = [
      ...deps.aiRoot.querySelectorAll<HTMLButtonElement>(
        ".recommendation-results button.result",
      ),
      ...deps.pinnedList.querySelectorAll<HTMLButtonElement>("button.result"),
      ...deps.results.querySelectorAll<HTMLButtonElement>("button.result"),
    ];
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const index = rows.indexOf(event.target as HTMLButtonElement);
      if (event.target === deps.searchInput || index >= 0) {
        event.preventDefault();
        if (event.key === "ArrowUp" && index <= 0) {
          if (index === 0) deps.searchInput.focus();
        } else
          rows[
            Math.max(
              0,
              Math.min(
                rows.length - 1,
                index + (event.key === "ArrowDown" ? 1 : -1),
              ),
            )
          ]?.focus();
      }
      return;
    }
    if (event.key === "Enter" && event.target === deps.searchInput) {
      event.preventDefault();
      deps.onSearchEnter();
      return;
    }
    // A focused control owns Enter; selecting a row must never also save it.
    if (target?.closest?.("button,summary")) return;
    if (shouldSubmit(event, composing, target === deps.newTitleInput)) {
      event.preventDefault();
      deps.onSave();
    }
  };

  document.addEventListener("compositionstart", onCompositionStart);
  document.addEventListener("compositionend", onCompositionEnd);
  document.addEventListener("keydown", onKeyDown);

  return () => {
    document.removeEventListener("compositionstart", onCompositionStart);
    document.removeEventListener("compositionend", onCompositionEnd);
    document.removeEventListener("keydown", onKeyDown);
  };
}
