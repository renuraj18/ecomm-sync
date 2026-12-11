import { describe, expect, it } from "vitest";
import { sizeOf } from "../src/marks.js";

describe("sizeOf", () => {
  it("reads the size at the end of the SKU", () => {
    expect(sizeOf(null, "SHIRT-FS01-LAVENDER-FULL-L")).toBe("L");
  });
  it("reads the size before a trailing design number", () => {
    expect(sizeOf(null, "SHIRT-MUTEDMUSTARDGOLDOCHRE-FULL-XL-23")).toBe("XL");
  });
  it("keeps a number that is itself the size", () => {
    expect(sizeOf(null, "VSETT-CORAL-FULL-C-44")).toBe("44");
  });
});
