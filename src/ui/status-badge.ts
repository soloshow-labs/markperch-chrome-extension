type Tone = "success" | "inactive" | "pending" | "neutral" | "configured";
const symbols: Record<Tone, string> = {
  success: "✓",
  inactive: "×",
  pending: "!",
  neutral: "…",
  configured: "i",
};
export function createStatusBadge() {
  const element = document.createElement("span");
  element.className = "status-badge";
  element.setAttribute("role", "status");
  const icon = document.createElement("span");
  icon.className = "status-badge-icon";
  icon.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  element.append(icon, label);
  return {
    element,
    set(tone: Tone, text: string) {
      if (element.dataset.tone === tone && label.textContent === text) return;
      element.dataset.tone = tone;
      icon.textContent = symbols[tone];
      label.textContent = text;
    },
  };
}
