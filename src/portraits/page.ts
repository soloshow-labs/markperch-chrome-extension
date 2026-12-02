import { extractPage } from "../page/extract";
import { publicURL } from "./evidence";
import type { PageSnippet } from "./model";
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
function decodeHtml(bytes: Uint8Array, contentType: string | null): string {
  const match = contentType?.match(/charset\s*=\s*["']?([^;"'\s]+)/i);
  const label = match?.[1]?.trim();
  if (
    label &&
    label.toLowerCase() !== "utf-8" &&
    label.toLowerCase() !== "utf8"
  ) {
    try {
      return new TextDecoder(label).decode(bytes);
    } catch {
      /* Fall back to UTF-8 for unrecognized charset labels. */
    }
  }
  return new TextDecoder().decode(bytes);
}
/** Only used in an extension document, never on a visited website or in the worker. */
export async function fetchSnippet(
  title: string,
  url: string,
  signal: AbortSignal,
  permitted: (origin: string) => Promise<boolean>,
  fetcher = fetch,
  maxRedirects = 3,
): Promise<PageSnippet> {
  const fallback = { title: title.slice(0, 100), text: "", available: false };
  let current = publicURL(url);
  if (!current || !(await permitted(current.origin))) return fallback;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  try {
    // Chromium fixed address-space mismatches under its allow policy mid-M150
    // (crbug.com/511815165). M151 is the first entire milestone with that fix.
    const major = Number(
      /\b(?:HeadlessChrome|Chrome)\/(\d+)/.exec(navigator.userAgent)?.[1] ?? 0,
    );
    if (major < 151) return fallback;
    const init = {
      credentials: "omit",
      redirect: "manual",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      targetAddressSpace: "public",
    } as const;
    const probe = new Request(current.href, init);
    if (
      !("targetAddressSpace" in probe) ||
      probe.targetAddressSpace !== "public"
    )
      return fallback;
    let response: Response | undefined;
    for (let hops = 0; ; hops++) {
      response = await fetcher(current.href, { ...init, signal: deadline });
      if (!REDIRECT_STATUSES.has(response.status)) break;
      await response.body?.cancel().catch(() => {});
      if (hops >= maxRedirects) return fallback;
      const location = response.headers.get("location");
      if (!location) return fallback;
      let resolved: URL;
      try {
        resolved = new URL(location, current.href);
      } catch {
        return fallback;
      }
      const next = publicURL(resolved.href);
      if (!next || !(await permitted(next.origin))) return fallback;
      current = next;
    }
    const contentType = response.headers.get("content-type");
    if (!response.ok || !contentType?.toLowerCase().includes("text/html")) {
      await response.body?.cancel();
      return fallback;
    }
    const reader = response.body?.getReader();
    if (!reader) return fallback;
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > 1_000_000) {
          await reader.cancel();
          return fallback;
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    deadline.throwIfAborted();
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    // Template contents are inert: scripts, frames and resource elements are never activated.
    const template = document.createElement("template");
    template.innerHTML = decodeHtml(bytes, contentType);
    // Preserve bounded meta description/title tags so SPA & landing pages retain metadata.
    const inertHead = document.createElement("head");
    let metaCount = 0;
    for (const meta of template.content.querySelectorAll("meta")) {
      if (metaCount++ >= 100) break;
      const copy = document.createElement("meta");
      const name = meta.getAttribute("name");
      const prop = meta.getAttribute("property");
      const content = meta.getAttribute("content");
      if (name) copy.setAttribute("name", name);
      if (prop) copy.setAttribute("property", prop);
      if (content) copy.setAttribute("content", content);
      inertHead.append(copy);
    }
    const page = extractPage({
      body: template.content,
      head: inertHead,
      implementation: document.implementation,
      title:
        template.content.querySelector("title")?.textContent?.slice(0, 512) ??
        title,
      URL: "",
    });
    const combined = [page.description, page.headings.join(" "), page.text]
      .filter((part) => part.trim())
      .join("\n")
      .trim()
      .slice(0, 450);
    return {
      title: page.title.slice(0, 100) || fallback.title,
      text: combined,
      available: !!(page.text.trim() || page.description.trim()),
    };
  } catch {
    signal.throwIfAborted();
    return fallback;
  }
}
