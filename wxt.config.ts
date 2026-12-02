import { defineConfig } from "wxt";
export default defineConfig({
  manifestVersion: 3,
  manifest: {
    name: "__MSG_extensionName__",
    default_locale: "zh_CN",
    description: "__MSG_extensionDescription__",
    minimum_chrome_version: "134",
    permissions: ["bookmarks", "storage", "activeTab", "scripting", "alarms"],
    optional_permissions: ["tabs"],
    optional_host_permissions: ["http://*/*", "https://*/*"],
    icons: {
      16: "icons/icon-16.png",
      32: "icons/icon-32.png",
      48: "icons/icon-48.png",
      128: "icons/icon-128.png",
    },
    action: {
      default_title: "__MSG_actionTitle__",
      default_icon: {
        16: "icons/icon-16.png",
        32: "icons/icon-32.png",
        48: "icons/icon-48.png",
        128: "icons/icon-128.png",
      },
    },
    commands: {
      "open-panel": {
        suggested_key: { default: "Alt+Shift+M" },
        description: "__MSG_openPanel__",
      },
    },
  },
  hooks: {
    "build:manifestGenerated": (_wxt, manifest) => {
      // Runtime-registered scripts use optional site grants, not WXT's inferred mandatory hosts.
      delete manifest.host_permissions;
      if (manifest.options_ui) manifest.options_ui.open_in_tab = true;
    },
  },
  vite: () => ({ build: { sourcemap: true } }),
});
