import { describe, expect, it } from "vitest";
import manifest from "../../extension/manifest.json";
import pkg from "../package.json";
import { EXTENSION_VERSION, SERVER_VERSION } from "../src/version.js";

describe("versions", () => {
  it("match the extension manifest and the server package", () => {
    expect(EXTENSION_VERSION).toBe(manifest.version);
    expect(SERVER_VERSION).toBe(pkg.version);
  });
});
