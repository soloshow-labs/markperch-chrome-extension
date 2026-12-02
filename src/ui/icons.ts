const SVG_NS = "http://www.w3.org/2000/svg";

export type IconName =
  | "folder"
  | "folder-plus"
  | "chevron-right"
  | "chevron-left"
  | "sparkles"
  | "search"
  | "x"
  | "edit"
  | "wand"
  | "settings"
  | "refresh"
  | "sun"
  | "moon"
  | "monitor"
  | "download"
  | "upload"
  | "trash"
  | "check"
  | "sliders"
  | "shield"
  | "database"
  | "key"
  | "bookmark"
  | "pin";

const PATHS: Record<IconName, readonly string[]> = {
  folder: [
    "M3 7a2 2 0 0 1 2-2h4.2a2 2 0 0 1 1.5.68l1.1 1.32H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z",
  ],
  "folder-plus": [
    "M3 7a2 2 0 0 1 2-2h4.2a2 2 0 0 1 1.5.68l1.1 1.32H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z",
    "M12 10.5v5",
    "M9.5 13h5",
  ],
  "chevron-right": ["m9 6 6 6-6 6"],
  "chevron-left": ["m15 6-6 6 6 6"],
  sparkles: [
    "M12 3l1.7 4.3L18 9l-4.3 1.7L12 15l-1.7-4.3L6 9l4.3-1.7L12 3Z",
    "M18.5 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2Z",
  ],
  search: ["M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z", "m20.5 20.5-4.2-4.2"],
  x: ["M6 6l12 12", "M18 6 6 18"],
  edit: ["M12 20h9", "M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4 11.5-11.5Z"],
  wand: [
    "m4 20 11-11",
    "m15 4 1 2 2 1-2 1-1 2-1-2-2-1 2-1 1-2Z",
    "M19 13l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6.6-1.4Z",
  ],
  settings: [
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
    "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z",
  ],
  refresh: ["M20 12a8 8 0 1 1-2.34-5.66", "M20 4v5h-5"],
  sun: [
    "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z",
    "M12 2v2",
    "M12 20v2",
    "m4.93 4.93 1.41 1.41",
    "m17.66 17.66 1.41 1.41",
    "M2 12h2",
    "M20 12h2",
    "m6.34 17.66-1.41 1.41",
    "m19.07 4.93-1.41 1.41",
  ],
  moon: ["M20 15.2A8 8 0 1 1 11.8 4a6.4 6.4 0 0 0 8.2 11.2Z"],
  monitor: [
    "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5Z",
    "M8 21h8",
    "M12 16v5",
  ],
  download: [
    "M12 3v12",
    "m7 10 5 5 5-5",
    "M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2",
  ],
  upload: [
    "M12 15V3",
    "m7 8 5-5 5 5",
    "M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2",
  ],
  trash: [
    "M4 7h16",
    "M10 11v6",
    "M14 11v6",
    "M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12",
    "M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3",
  ],
  check: ["M5 12.5l4.5 4.5L19 7.5"],
  sliders: ["M4 7h16", "M4 17h16", "M9 4v6", "M15 14v6"],
  shield: ["M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6l-7-3Z"],
  database: [
    "M4 6c0 1.66 3.58 3 8 3s8-1.34 8-3-3.58-3-8-3-8 1.34-8 3Z",
    "M4 6v6c0 1.66 3.58 3 8 3s8-1.34 8-3V6",
    "M4 12v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6",
  ],
  key: [
    "M8.5 14.5a4.5 4.5 0 1 1 4.18-6.17L21 8.33V12h-2.5v2.5H16v2h-2.82A4.5 4.5 0 0 1 8.5 14.5Z",
  ],
  bookmark: [
    "M7 3.5h10a1.5 1.5 0 0 1 1.5 1.5v15.5L12 16l-6.5 4.5V5A1.5 1.5 0 0 1 7 3.5Z",
  ],
  pin: [
    "M12 17v5",
    "M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z",
  ],
};

export function icon(name: IconName, size = 16, className = ""): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.75");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", className ? `ui-icon ${className}` : "ui-icon");
  for (const d of PATHS[name]) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}
