import { defineConfig } from "wxt";
import { EXTENSION_KEY } from "../engine/src/identity";

export default defineConfig({
  srcDir: ".",
  manifest: {
    name: "Loupe",
    key: EXTENSION_KEY,
    description: "Find design and accessibility problems on any page, with the exact fix. Your coding agent applies it.",
    permissions: ["scripting", "sidePanel", "tabs"],
    // The content script already runs on every page. This also lets loupe load its
    // checks into a page when they are needed, and take the picture of an element.
    host_permissions: ["<all_urls>"],
    action: { default_title: "Open Loupe" },
    side_panel: { default_path: "sidepanel.html" },
    commands: {
      "toggle-inspect": {
        suggested_key: { default: "Alt+Shift+L" },
        description: "Start or stop picking an element",
      },
    },
  },
});
