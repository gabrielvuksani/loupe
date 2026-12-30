import { coverTyped, type Cover, type CoverOptions } from "./lib/cover";
import type { Reply, ToBackground } from "./lib/messages";

// Runs in every frame of a page that a picture is taken of. It asks what to do and answers with what came of
// it, all in one go. So a frame that loads again cannot be asked without having this, and one that comes too
// late is told nothing and hides nothing.
export default defineUnlistedScript(async (): Promise<Cover | false> => {
  const asked = (await browser.runtime.sendMessage({ type: "cover" } satisfies ToBackground)) as Reply<CoverOptions | null>;
  return "ok" in asked && asked.ok ? coverTyped(asked.ok) : false;
});
