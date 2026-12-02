import { defineContentScript } from "wxt/utils/define-content-script";
import { mountLauncher } from "../src/page/launcher";
export default defineContentScript({
  matches: ["http://*/*", "https://*/*"],
  registration: "runtime",
  main() {
    const key = "__markperchMounted";
    const state = globalThis as typeof globalThis & {
      __markperchMounted?: boolean;
    };
    if (state[key]) return;
    state[key] = true;
    mountLauncher();
  },
});
