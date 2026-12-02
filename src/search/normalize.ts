import { pinyin } from "pinyin-pro";
import { cleanText, normalizeText } from "../shared/text";

export const normalize = normalizeText;

const HAN_TEST = /[\p{Script=Han}]/u;
const HAN_SPLIT = /([\p{Script=Han}]+)/u;

export function romanize(text: string): [string, string] {
  const cleaned = cleanText(text);
  if (!HAN_TEST.test(cleaned)) {
    const normalized = cleaned.toLowerCase();
    return [normalized, normalized];
  }
  const parts = cleaned.split(HAN_SPLIT);
  let full = "";
  let initials = "";
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (!part) continue;
    if (i % 2 === 1) {
      const syllables = pinyin(part, { toneType: "none", type: "array" });
      for (const word of syllables) {
        full += word;
        initials += /^[a-z]/i.test(word) ? word[0]! : word;
      }
    } else {
      full += part;
      initials += part;
    }
  }
  return [normalizeText(full), normalizeText(initials)];
}
