import { describe, it, expect } from "vitest";
import { createHash, createPublicKey } from "node:crypto";
import { EXTENSION_ID, EXTENSION_KEY } from "@loupe/engine";

describe("the extension's fixed identity", () => {
  it("has an id that Chrome will derive from the key", () => {
    const digest = createHash("sha256").update(Buffer.from(EXTENSION_KEY, "base64")).digest("hex").slice(0, 32);
    const id = [...digest].map((c) => String.fromCharCode(97 + Number.parseInt(c, 16))).join("");
    expect(EXTENSION_ID).toBe(id);
  });

  it("holds a public key only", () => {
    expect(createPublicKey({ key: Buffer.from(EXTENSION_KEY, "base64"), format: "der", type: "spki" }).type).toBe("public");
  });
});
