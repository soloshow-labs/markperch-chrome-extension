export type Language = "zh-CN" | "en";
export const defaultLanguage: Language = "zh-CN";
let language: Language = defaultLanguage;
const english: Record<string, string> = {};

export function normalizeLanguage(value: unknown): Language {
  return value === "en" ? "en" : defaultLanguage;
}
export function setLanguage(value: unknown): Language {
  language = normalizeLanguage(value);
  return language;
}
export const getLanguage = () => language;
export function registerMessages(messages: Record<string, string>) {
  Object.assign(english, messages);
}
/** Translate owned interface messages only; interpolated user data stays intact. */
export function t(message: string, ...values: unknown[]): string {
  const template = language === "en" ? (english[message] ?? message) : message;
  return template.replace(/\{(\d+)\}/g, (match, index: string) =>
    Number(index) < values.length ? String(values[Number(index)]) : match,
  );
}
export function translateError(message: string): string {
  if (language !== "en") return message;
  const prefix = "AI 设置：";
  return message.startsWith(prefix)
    ? `${t("AI 设置")}: ${t(message.slice(prefix.length))}`
    : t(message);
}
