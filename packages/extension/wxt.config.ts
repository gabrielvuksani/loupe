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
    // loupe's own pages show what a website contains, so they load nothing but their own files and
    // talk to nothing but loupe on this computer. data: is for pictures of elements.
    content_security_policy: {
      extension_pages: "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src data: ws://127.0.0.1:8791; base-uri 'none'; form-action 'none'",
    },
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
