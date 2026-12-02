export type ThemeMode = "system" | "light" | "dark";

export function normalizeTheme(value: unknown): ThemeMode {
  return value === "light" || value === "dark" ? value : "system";
}

let currentTheme: ThemeMode = "system";
const listeners = new Set<(mode: ThemeMode) => void>();
let cleanupThemeWatchers: (() => void) | undefined;
let watcherGeneration = 0;

function resetThemeWatchers(): void {
  const cleanup = cleanupThemeWatchers;
  cleanupThemeWatchers = undefined;
  watcherGeneration += 1;
  cleanup?.();
}

export function getTheme(): ThemeMode {
  return currentTheme;
}

export function applyTheme(mode: ThemeMode): void {
  currentTheme = normalizeTheme(mode);
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (currentTheme === "system") {
    root.removeAttribute("data-theme");
    root.style.colorScheme = "light dark";
  } else {
    root.dataset.theme = currentTheme;
    root.style.colorScheme = currentTheme;
  }
  root.dataset.resolvedTheme = resolvedTheme(currentTheme);
  for (const listener of listeners) listener(currentTheme);
}

export function subscribeTheme(
  listener: (mode: ThemeMode) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function readTheme(): Promise<ThemeMode> {
  try {
    const raw = await chrome.storage.local.get("theme");
    return normalizeTheme(raw?.theme);
  } catch {
    return "system";
  }
}

export async function saveTheme(mode: ThemeMode): Promise<ThemeMode> {
  const normalized = normalizeTheme(mode);
  applyTheme(normalized);
  try {
    await chrome.storage.local.set({ theme: normalized });
  } catch {
    /* Ignore storage errors in isolated jsdom/unit environments. */
  }
  return normalized;
}

export function resolvedTheme(mode: ThemeMode): "light" | "dark" {
  if (mode === "dark") return "dark";
  if (mode === "light") return "light";
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)")?.matches
  )
    return "dark";
  return "light";
}

export function nextTheme(mode: ThemeMode): ThemeMode {
  return resolvedTheme(mode) === "dark" ? "light" : "dark";
}

export async function initializeTheme(): Promise<ThemeMode> {
  resetThemeWatchers();
  const generation = watcherGeneration;

  const cleanups: (() => void)[] = [];
  let tornDown = false;
  const teardown = () => {
    if (tornDown) return;
    tornDown = true;
    if (cleanupThemeWatchers === teardown) cleanupThemeWatchers = undefined;
    if (watcherGeneration === generation) watcherGeneration += 1;
    for (const fn of cleanups) fn();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", teardown, { once: true });
    cleanups.push(() => window.removeEventListener("pagehide", teardown));
  }
  cleanupThemeWatchers = teardown;

  const mode = await readTheme();
  if (tornDown || generation !== watcherGeneration) return getTheme();
  applyTheme(mode);
  if (tornDown || generation !== watcherGeneration) return getTheme();

  const media =
    typeof window !== "undefined"
      ? window.matchMedia?.("(prefers-color-scheme: dark)")
      : undefined;
  if (media?.addEventListener) {
    const onMediaChange = () => {
      if (currentTheme === "system") applyTheme("system");
    };
    media.addEventListener("change", onMediaChange);
    cleanups.push(() => media.removeEventListener?.("change", onMediaChange));
  }
  try {
    const storageListener: Parameters<
      typeof chrome.storage.onChanged.addListener
    >[0] = (changes, area) => {
      if (area === "local" && changes.theme)
        applyTheme(normalizeTheme(changes.theme.newValue));
    };
    chrome.storage?.onChanged?.addListener(storageListener);
    cleanups.push(() =>
      chrome.storage?.onChanged?.removeListener?.(storageListener),
    );
  } catch {
    /* Ignore when chrome.storage.onChanged is not stubbed. */
  }
  return mode;
}
