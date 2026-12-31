import { describe, expect, it } from "vitest";
import { addressOf } from "../src/address";

describe("addressOf", () => {
  it.each([
    ["https://x.test/a?b=1#part", "https://x.test/a?b=1"],
    ["https://x.test/a", "https://x.test/a"],
    ["https://x.test/#/settings", "https://x.test/#/settings"],
    ["https://x.test/#!/settings#part", "https://x.test/#!/settings#part"],
    // Apps that keep their routes there add an empty one to their first page.
    ["https://x.test/#/", "https://x.test/"],
    ["https://x.test/#!/", "https://x.test/"],
  ])("%s is %s", (url, address) => expect(addressOf(url)).toBe(address));
});
