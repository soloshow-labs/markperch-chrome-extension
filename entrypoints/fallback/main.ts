import { initializeLanguage } from "../../src/i18n";
import { initializeTheme } from "../../src/ui/theme";
import "../../src/ui/styles/tokens.css";
import "../../src/ui/styles/base.css";
import "../../src/ui/styles/panel.css";
import { mountPanel } from "../../src/ui/panel";
async function start() {
  if (window.top !== window) return;
  await Promise.all([initializeLanguage(), initializeTheme()]);

  mountPanel(document.querySelector<HTMLElement>("#app")!);
}
void start();
