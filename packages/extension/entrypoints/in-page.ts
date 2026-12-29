import axe from "axe-core";
import { createInPage, type Axe } from "@loupe/engine/in-page";

// loupe's checks with axe-core inside, about 600 KB. It is loaded into a page only when it is
// needed: by the content script here, and by the daemon in the pages it opens.
export default defineUnlistedScript(() => {
  (globalThis as { __loupe?: unknown }).__loupe = createInPage(axe as unknown as Axe);
});
