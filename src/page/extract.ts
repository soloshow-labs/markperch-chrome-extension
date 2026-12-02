import { Readability } from "@mozilla/readability";
import type { PageEvidence } from "../recommendation/types";
import { cleanText } from "../shared/text";
export type ExtractBudget = { nodes: number; text: number; output: number };
export const extractBudget: ExtractBudget = {
  nodes: 4000,
  text: 30000,
  output: 6000,
};
const skip = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "IFRAME",
  "FORM",
  "INPUT",
  "TEXTAREA",
  "SELECT",
  "OPTION",
  "BUTTON",
  "SVG",
  "CANVAS",
  "NAV",
  "FOOTER",
  "ASIDE",
  "DIALOG",
  "MENU",
  "TEMPLATE",
]);
const tags = new Set([
  "ARTICLE",
  "MAIN",
  "SECTION",
  "DIV",
  "P",
  "H1",
  "H2",
  "H3",
  "H4",
  "UL",
  "OL",
  "LI",
  "PRE",
  "CODE",
  "TABLE",
  "TR",
  "TD",
  "TH",
  "BLOCKQUOTE",
  "SPAN",
  "A",
]);
function safeSlice(value: string, maxLen: number): string {
  if (maxLen <= 0) return "";
  if (value.length <= maxLen) return value;
  const sliced = value.slice(0, maxLen);
  return /[\uD800-\uDBFF]$/.test(sliced) ? sliced.slice(0, -1) : sliced;
}
function safeTailSlice(value: string, maxLen: number): string {
  if (maxLen <= 0) return "";
  if (value.length <= maxLen) return value;
  const sliced = value.slice(-maxLen);
  return /^[\uDC00-\uDFFF]/.test(sliced) ? sliced.slice(1) : sliced;
}
function hasPrivateMarker(element: Element) {
  const style = (element as HTMLElement).style;
  return (
    element.hasAttribute("contenteditable") ||
    element.hasAttribute("data-markperch") ||
    element.hasAttribute("hidden") ||
    element.getAttribute("aria-hidden")?.toLowerCase() === "true" ||
    style?.display === "none" ||
    style?.visibility === "hidden" ||
    style?.visibility === "collapse" ||
    style?.contentVisibility === "hidden"
  );
}
/** Copy only bounded safe nodes; never clone the original subtree or read form values. */
export function extractPage(
  doc: Pick<Document, "implementation" | "title" | "URL"> & {
    designMode?: string;
    body: HTMLElement | DocumentFragment | null;
    head: HTMLHeadElement | null;
  },
  budget: ExtractBudget = extractBudget,
): PageEvidence {
  const maxNodes = Math.max(1, Math.min(4000, budget.nodes));
  const maxText = Math.max(1, Math.min(30000, budget.text));
  const maxOutput = Math.max(1, Math.min(6000, budget.output));
  const copy = doc.implementation.createHTMLDocument("");
  let visited = 0,
    chars = 0,
    truncated = false;
  const headings: string[] = [],
    pieces: string[] = [];
  // Iterative sibling traversal avoids materializing an unbounded childNodes array.
  const stack: { node: Node; parent: HTMLElement }[] = [];
  // Prefer the richest article (e.g. GitHub README or longest post in a multi-card feed),
  // falling back to <main> when multi-article cards are only tiny stubs.
  const renderedExclusions = new WeakMap<Element, boolean>();
  const excluded = (el: Element): boolean => {
    if (skip.has(el.tagName.toUpperCase()) || hasPrivateMarker(el)) return true;
    // Inert fragments have no rendered styles. Their inline exclusions still apply.
    const view = el.ownerDocument.defaultView;
    if (!el.isConnected || !view) return false;
    if (!("style" in el)) return true;
    const cached = renderedExclusions.get(el);
    if (cached !== undefined) return cached;
    const style = view.getComputedStyle(el);
    const hidden =
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse" ||
      style.contentVisibility === "hidden";
    renderedExclusions.set(el, hidden);
    return hidden;
  };
  const allowedAncestry = (el: Element | null): boolean => {
    for (let ancestor = el; ancestor; ancestor = ancestor.parentElement) {
      if (excluded(ancestor)) return false;
    }
    return true;
  };
  const body =
    doc.designMode?.toLowerCase() === "on" ||
    (doc.body?.nodeType === 1 && !allowedAncestry(doc.body as HTMLElement))
      ? null
      : doc.body;
  const articles: HTMLElement[] = [];
  let mainEl: HTMLElement | null = null;
  if (body) {
    let inspected = 0;
    for (const node of body.querySelectorAll<HTMLElement>("article,main")) {
      if (inspected++ >= maxNodes || (mainEl && articles.length >= 12)) break;
      if (node.tagName === "MAIN") {
        if (!mainEl && allowedAncestry(node)) mainEl = node;
      } else if (articles.length < 12 && allowedAncestry(node)) {
        articles.push(node);
      }
    }
  }
  let root: HTMLElement | DocumentFragment | null = null;
  if (articles.length === 1) {
    root = articles[0]!;
  } else if (articles.length > 1) {
    const sampleLength = (el: HTMLElement) => {
      let seenNodes = 0;
      let len = 0;
      const probe: Node[] = [];
      if (el.firstChild) probe.push(el.firstChild);
      while (probe.length && seenNodes < 80 && len < 600) {
        const cur = probe.pop()!;
        seenNodes++;
        if (cur.nextSibling) probe.push(cur.nextSibling);
        if (cur.nodeType === 3) {
          len += (cur.nodeValue ?? "").replace(/\s+/g, " ").trim().length;
        } else if (cur.nodeType === 1) {
          const child = cur as HTMLElement;
          if (excluded(child)) continue;
          if (child.firstChild) probe.push(child.firstChild);
        }
      }
      return len;
    };
    let best: HTMLElement | null = null;
    let bestLen = -1;
    for (const candidate of articles) {
      const len = sampleLength(candidate);
      if (len > bestLen) {
        bestLen = len;
        best = candidate;
      }
    }
    root = best && bestLen >= 140 ? best : (mainEl ?? best ?? body);
  } else {
    root = mainEl ?? body;
  }
  if (root?.firstChild)
    stack.push({ node: root.firstChild, parent: copy.body });
  while (stack.length && visited < maxNodes && chars < maxText) {
    const { node, parent } = stack.pop()!;
    visited++;
    if (node.nextSibling) stack.push({ node: node.nextSibling, parent });
    if (node.nodeType === 3) {
      const raw = node.nodeValue ?? "";
      const bounded = safeSlice(raw, maxText - chars);
      const value = bounded.replace(/\s+/g, " ");
      if (raw.length > 0 && bounded.length === 0 && maxText - chars === 1) {
        chars = maxText;
        truncated = true;
      } else {
        chars += bounded.length;
        if (raw.length > value.length && chars >= maxText) truncated = true;
      }
      parent.append(copy.createTextNode(value));
      if (value.trim()) pieces.push(value.trim());
    } else if (node.nodeType === 1) {
      const element = node as HTMLElement;
      if (excluded(element)) continue;
      const target = copy.createElement(
        tags.has(element.tagName) ? element.tagName.toLowerCase() : "div",
      );
      const rawId = element.getAttribute("id");
      if (rawId) {
        const safeId = safeSlice(rawId.replace(/\s+/g, " ").trim(), 80).trim();
        if (safeId) target.setAttribute("id", safeId);
      }
      const rawClass = element.getAttribute("class");
      if (rawClass) {
        const safeClass = safeSlice(
          rawClass.replace(/\s+/g, " ").trim(),
          160,
        ).trim();
        if (safeClass) target.setAttribute("class", safeClass);
      }
      parent.append(target);
      if (element.firstChild)
        stack.push({ node: element.firstChild, parent: target });
    }
  }
  truncated ||= stack.length > 0;
  for (const h of copy.querySelectorAll("h1,h2,h3")) {
    if (headings.length === 12) break;
    const text = safeSlice(h.textContent?.trim() ?? "", 160).trim();
    if (text) headings.push(text);
  }
  let article = "";
  try {
    article =
      new Readability(copy, {
        maxElemsToParse: maxNodes + 10,
        charThreshold: 100,
      })
        .parse()
        ?.textContent?.trim() ?? "";
  } catch {
    /* Bounded fragments remain available. */
  }
  const source = article || pieces.join("\n");
  // Headings are separate evidence; body includes both ends when clipped.
  const headLen = Math.floor(maxOutput * 0.75);
  const tailLen = Math.max(1, Math.floor(maxOutput * 0.25) - 3);
  const text =
    source.length <= maxOutput
      ? source
      : `${safeSlice(source, headLen)}\n…\n${safeTailSlice(source, tailLen)}`;
  const metadata = new Map<string, string>();
  const metadataKeys = new Set([
    "description",
    "og:description",
    "twitter:description",
    "og:title",
    "twitter:title",
  ]);
  const pageTags: string[] = [];
  const seenTags = new Set<string>();
  const addTag = (raw: string) => {
    const cleaned = safeSlice(cleanText(raw), 48).trim();
    if (!cleaned || cleaned.length < 2) return;
    const norm = cleaned.toLowerCase();
    if (seenTags.has(norm) || pageTags.length >= 8) return;
    seenTags.add(norm);
    pageTags.push(cleaned);
  };
  // Head metadata is bounded independently, including an oversized title node.
  if (doc.head && "querySelectorAll" in doc.head) {
    let metaCount = 0;
    for (const n of doc.head.querySelectorAll("meta")) {
      if (metaCount++ >= 100) break;
      const key = (n.getAttribute("property") || n.getAttribute("name") || "")
        .trim()
        .toLowerCase();
      const value = safeSlice(n.getAttribute("content") ?? "", 512).trim();
      if (!value) continue;
      if (metadataKeys.has(key) && !metadata.has(key)) {
        metadata.set(key, value);
      } else if (key === "keywords") {
        for (const part of value.split(/[,，;；]/)) addTag(part);
      } else if (key === "article:tag" || key === "article:section") {
        addTag(value);
      } else if (
        key === "og:type" &&
        !["website", "object", "profile"].includes(value.toLowerCase())
      ) {
        addTag(value);
      }
    }
  }
  const genericSchemaTypes = new Set([
    "webpage",
    "website",
    "collectionpage",
    "itempage",
    "profilepage",
    "searchresultspage",
    "breadcrumblist",
    "listitem",
    "organization",
    "person",
    "imageobject",
    "videoobject",
    "audioobject",
    "mediaobject",
    "searchaction",
    "readaction",
    "entrypoint",
    "thing",
    "place",
    "postaladdress",
    "contactpoint",
    "offer",
    "aggregaterating",
    "rating",
  ]);
  const collectJsonLdNodes = (
    rootValue: unknown,
  ): Record<string, unknown>[] => {
    const nodes: Record<string, unknown>[] = [];
    const queue: unknown[] = [rootValue];
    while (queue.length && nodes.length < 16) {
      const cur = queue.shift();
      if (Array.isArray(cur)) {
        for (const item of cur) {
          if (queue.length + nodes.length >= 32) break;
          queue.push(item);
        }
      } else if (cur && typeof cur === "object") {
        const obj = cur as Record<string, unknown>;
        nodes.push(obj);
        if (Array.isArray(obj["@graph"])) queue.push(obj["@graph"]);
      }
    }
    return nodes;
  };
  const ldNodes: Record<string, unknown>[] = [];
  let scannedLdScripts = 0;
  let parsedLdScripts = 0;
  for (const container of [doc.head, body]) {
    if (!container || !("querySelectorAll" in container)) continue;
    for (const script of container.querySelectorAll(
      'script[type^="application/ld+json" i]',
    )) {
      if (
        pageTags.length >= 8 ||
        scannedLdScripts >= 12 ||
        parsedLdScripts >= 4
      )
        break;
      scannedLdScripts++;
      if (
        hasPrivateMarker(script) ||
        (container === body && !allowedAncestry(script.parentElement))
      )
        continue;
      const raw = script.textContent?.trim() ?? "";
      if (!raw || raw.length > 16_384) continue;
      try {
        const parsed = JSON.parse(raw);
        parsedLdScripts++;
        ldNodes.push(...collectJsonLdNodes(parsed));
      } catch {
        /* Ignore malformed JSON-LD blocks. */
      }
    }
    if (pageTags.length >= 8 || scannedLdScripts >= 12 || parsedLdScripts >= 4)
      break;
  }
  for (const obj of ldNodes) {
    if (pageTags.length >= 8) break;
    const kw = obj.keywords;
    if (typeof kw === "string") {
      for (const part of kw.split(/[,，;；]/)) addTag(part);
    } else if (Array.isArray(kw)) {
      for (const entry of kw) {
        if (typeof entry === "string") {
          for (const part of entry.split(/[,，;；]/)) addTag(part);
        }
      }
    }
    const about = obj.about;
    const aboutItems = Array.isArray(about) ? about : [about];
    for (const item of aboutItems) {
      if (typeof item === "string") addTag(item);
      else if (item && typeof item === "object") {
        const name = (item as Record<string, unknown>).name;
        if (typeof name === "string") addTag(name);
      }
    }
  }
  for (const obj of ldNodes) {
    if (pageTags.length >= 8) break;
    const schemaType = obj["@type"];
    const types = Array.isArray(schemaType) ? schemaType : [schemaType];
    for (const t of types) {
      if (
        typeof t === "string" &&
        !genericSchemaTypes.has(t.trim().toLowerCase())
      ) {
        addTag(t);
      }
    }
  }
  // Social metadata is a fallback, not extra prompt content. Empty ordinary
  // descriptions must not hide a useful description later in the bounded head.
  const description =
    metadata.get("description") ||
    metadata.get("og:description") ||
    metadata.get("twitter:description") ||
    "";
  const title =
    safeSlice(doc.title, 512).trim() ||
    metadata.get("og:title") ||
    metadata.get("twitter:title") ||
    "";
  return {
    title,
    url: safeSlice(doc.URL, 32768),
    description,
    headings,
    ...(pageTags.length ? { tags: pageTags } : {}),
    text: safeSlice(text, maxOutput),
    truncated: truncated || source.length > maxOutput,
    mode: text ? "body" : "metadata",
  };
}
