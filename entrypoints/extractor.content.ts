import { defineContentScript } from "wxt/utils/define-content-script";
import { extractPage } from "../src/page/extract";
export default defineContentScript({
  matches: ["http://*/*", "https://*/*"],
  registration: "runtime",
  main() {
    const context = globalThis as typeof globalThis & {
      __markperchExtractor?: boolean;
    };
    if (context.__markperchExtractor) return;
    context.__markperchExtractor = true;
    chrome.runtime.onMessage.addListener((message, sender, respond) => {
      if (
        sender.id !== chrome.runtime.id ||
        sender.tab ||
        message?.type !== "extract-page"
      )
        return false;
      respond(extractPage(document));
      return false;
    });
  },
});
