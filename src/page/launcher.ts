import { setLanguage, type Language } from "../i18n/core";
import { t } from "../i18n/launcher";
import { rpc } from "../ui/rpc";
type ThemeMode = "system" | "light" | "dark";
let cleanupLauncherTheme: (() => void) | undefined;
export function mountLauncher() {
  cleanupLauncherTheme?.();
  cleanupLauncherTheme = undefined;
  if (!document.documentElement) return;
  let href = location.href,
    revision = 0,
    position = { x: 1, y: 0.55 },
    hidden = false,
    themeMode: ThemeMode = "system";
  const host = document.createElement("div");
  if (!(host instanceof HTMLElement)) return;
  host.dataset.markperch = "launcher";
  const shadow = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = `
    :host{all:initial;position:fixed;z-index:2147483646;right:0;top:55%;width:44px;height:44px;display:none;color-scheme:light dark;font:13px system-ui!important;transform:translateX(24px);transition:transform .18s ease,right .22s ease,opacity .16s ease}
    :host(:hover),:host([data-dragging]),:host([data-keyboard-focus]){transform:translateX(0)}
    :host(:hover) .hide,:host([data-dragging]) .hide,:host([data-keyboard-focus]) .hide{opacity:1;visibility:visible;pointer-events:auto}
    :host([data-dragging]){transition:none}
    :host([data-dragging]) .open{border-radius:50%;border-right:1px solid #bfd4c8;cursor:grabbing}
    @media (prefers-reduced-motion:reduce){:host{transition:none}}
    button{box-sizing:border-box;display:grid;place-items:center;margin:0;padding:0;font:inherit;cursor:pointer;-webkit-tap-highlight-color:transparent}
    .open{width:44px;height:44px;border:1px solid rgba(15,23,42,.1);border-right:0;border-radius:22px 0 0 22px;background:#ffffff;color:#059669;box-shadow:0 4px 16px rgba(15,23,42,.12);touch-action:none}
    .open:hover{background:#f7f8fa}
    button:focus-visible{outline:2px solid #10b981;outline-offset:2px}
    svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.85;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
    .hide{position:absolute;left:-8px;top:-8px;width:24px;height:24px;border:1px solid rgba(15,23,42,.12);border-radius:50%;background:#ffffff;color:#64748b;box-shadow:0 2px 6px rgba(15,23,42,.1);opacity:0;visibility:hidden;pointer-events:none}
    .hide:hover{background:#f1f5f9;color:#0f172a}
    .hide svg{width:12px;height:12px;stroke-width:2}
    .status{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
    :host([data-resolved-theme="dark"]) .open{background:#13161c;border-color:rgba(255,255,255,.12);color:#34d399;box-shadow:0 4px 18px rgba(0,0,0,.5)}
    :host([data-resolved-theme="dark"]) .open:hover{background:#1e232d}
    :host([data-resolved-theme="dark"][data-dragging]) .open{border-right:1px solid rgba(255,255,255,.12)}
    :host([data-resolved-theme="dark"]) .hide{background:#13161c;border-color:rgba(255,255,255,.14);color:#94a3b8}
    :host([data-resolved-theme="dark"]) .hide:hover{background:#1e232d;color:#f1f5f9}
  `;
  const darkMedia =
    typeof window !== "undefined"
      ? window.matchMedia?.("(prefers-color-scheme: dark)")
      : undefined;
  function syncResolvedTheme() {
    host.dataset.resolvedTheme =
      themeMode === "dark" || (themeMode === "system" && !!darkMedia?.matches)
        ? "dark"
        : "light";
  }
  function syncTheme(mode: ThemeMode) {
    themeMode = mode === "light" || mode === "dark" ? mode : "system";
    if (themeMode === "system") host.removeAttribute("data-theme");
    else host.dataset.theme = themeMode;
    syncResolvedTheme();
  }
  syncResolvedTheme();
  if (darkMedia?.addEventListener) {
    darkMedia.addEventListener("change", syncResolvedTheme);
    const onPageHide = (event: PageTransitionEvent) => {
      if (!event.persisted) teardown();
    };
    const onPageShow = () => {
      syncResolvedTheme();
    };
    const teardown = () => {
      if (cleanupLauncherTheme === teardown) cleanupLauncherTheme = undefined;
      darkMedia.removeEventListener?.("change", syncResolvedTheme);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    cleanupLauncherTheme = teardown;
  }
  function icon(path: string) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const shape = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "path",
    );
    shape.setAttribute("d", path);
    svg.append(shape);
    return svg;
  }
  const bookmark =
    "M7 3.5h10a1.5 1.5 0 0 1 1.5 1.5v15.5L12 16l-6.5 4.5V5A1.5 1.5 0 0 1 7 3.5Z";
  const open = document.createElement("button");
  open.type = "button";
  open.className = "open";
  open.append(icon(bookmark));
  const openTitle = () =>
    t("收藏当前页面（Alt+Shift+M）；拖动调整位置，松手后靠右");
  const openLabel = () => t("打开归签收藏面板");
  open.title = openTitle();
  open.setAttribute("aria-label", openLabel());
  const hide = document.createElement("button");
  hide.type = "button";
  hide.append(icon("M6 6l12 12M18 6 6 18"));
  hide.className = "hide";
  hide.title = t("在此网站隐藏悬浮按钮");
  hide.setAttribute("aria-label", hide.title);
  const status = document.createElement("span");
  status.className = "status";
  status.setAttribute("role", "status");
  shadow.append(style, open, hide, status);
  shadow.addEventListener("focusin", () => {
    host.toggleAttribute(
      "data-keyboard-focus",
      !!shadow.querySelector(":focus-visible"),
    );
  });
  shadow.addEventListener("focusout", () =>
    host.removeAttribute("data-keyboard-focus"),
  );
  shadow.addEventListener("pointerdown", () =>
    host.removeAttribute("data-keyboard-focus"),
  );
  document.documentElement.append(host);
  const place = () => {
    const travel = Math.max(0, innerHeight - 76);
    host.style.left = "auto";
    host.style.right = "0px";
    host.style.top = `${20 + Math.max(0, Math.min(1, position.y)) * travel}px`;
  };
  const state = () => {
    if (location.href !== href) {
      href = location.href;
      revision++;
    }
    return { url: href, revision };
  };
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  function notice(message: string) {
    clearTimeout(noticeTimer);
    open.replaceChildren(icon("M12 4v10M12 19h.01"));
    open.title = message;
    open.setAttribute("aria-label", message);
    status.textContent = message;
    host.style.display = "block";
    noticeTimer = setTimeout(() => {
      open.replaceChildren(icon(bookmark));
      open.title = openTitle();
      open.setAttribute("aria-label", openLabel());
      status.textContent = "";
      if (hidden) host.style.display = "none";
    }, 8000);
  }
  let drag: { x: number; y: number; left: number; top: number } | null = null,
    moved = false;
  open.addEventListener("pointerdown", (event) => {
    if (!event.isTrusted || !event.isPrimary || event.button !== 0) return;
    moved = false;
    host.setAttribute("data-dragging", "");
    const box = host.getBoundingClientRect();
    drag = { x: event.clientX, y: event.clientY, left: box.left, top: box.top };
    open.setPointerCapture(event.pointerId);
  });
  open.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const dx = event.clientX - drag.x,
      dy = event.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 5) moved = true;
    if (moved) {
      position = {
        x: 1,
        y: Math.max(
          0,
          Math.min(1, (drag.top + dy - 20) / Math.max(1, innerHeight - 76)),
        ),
      };
      const width = document.documentElement.clientWidth;
      const left = Math.max(
        0,
        Math.min(Math.max(0, width - 44), drag.left + dx),
      );
      host.style.right = `${Math.max(0, width - 44 - left)}px`;
      host.style.top = `${20 + position.y * Math.max(0, innerHeight - 76)}px`;
    }
  });
  function finishDrag(persist: boolean) {
    if (!drag) return;
    drag = null;
    host.removeAttribute("data-dragging");
    place();
    if (persist && moved)
      void rpc({ type: "position", ...position }).catch(() => {});
    if (!persist) moved = false;
  }
  open.addEventListener("pointerup", () => finishDrag(true));
  open.addEventListener("pointercancel", () => finishDrag(false));
  open.addEventListener("lostpointercapture", () => finishDrag(false));
  open.addEventListener("click", (event) => {
    if (event.isTrusted && (!moved || event.detail === 0))
      void rpc({ type: "open-panel" }).catch(() => notice(t("请重新打开归签")));
  });
  hide.addEventListener("click", (event) => {
    if (event.isTrusted)
      void rpc({ type: "hide-origin" })
        .then(() => {
          hidden = true;
          host.style.display = "none";
        })
        .catch(() => notice(t("暂时无法隐藏，请重试")));
  });
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (message?.type === "page-state") {
      respond(state());
      return false;
    }
    return false;
  });
  const refresh = () =>
    rpc<{
      enabled: boolean;
      position: { x: number; y: number };
      language?: Language;
      theme?: ThemeMode;
    }>({
      type: "launcher-config",
    })
      .then((settings) => {
        setLanguage(settings.language);
        syncTheme(settings.theme ?? "system");
        open.title = openTitle();
        open.setAttribute("aria-label", openLabel());
        hide.title = t("在此网站隐藏悬浮按钮");
        hide.setAttribute("aria-label", hide.title);
        hidden = !settings.enabled;
        position = settings.position;
        host.style.display = hidden ? "none" : "block";
        place();
      })
      .catch(() => {
        host.style.display = "none";
      });
  void refresh();
  window.addEventListener("resize", place);
  window.addEventListener("popstate", state);
  window.addEventListener("hashchange", state);
  // Navigation API covers pushState/replaceState in Chrome without patching the page's world.
  (
    window as Window & { navigation?: EventTarget }
  ).navigation?.addEventListener("currententrychange", state);
  window.addEventListener("pageshow", state);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      state();
      void refresh();
    }
  });
}
