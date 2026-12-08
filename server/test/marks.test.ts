import { describe, expect, it } from "vitest";
import { judge, scanCandidates, sizeOf, sleeveOf, type Scanned } from "../src/marks.js";

const line = (extra: Partial<Scanned> = {}): Scanned => ({
  firm: "A", platform: "Meesho", sub_order_id: "111111111111_1", sku: "K", product: null, size: null, qty: 1,
  status: "Ready to Ship", awb: "VL0001", courier: null, dispatch_date: null, mark: null, marked_at: null, ...extra,
});

describe("scanning a label", () => {
  it("tries a square code's parts as well as the whole", () => {
    expect(scanCandidates(" vl0086318989475 ")).toEqual(["VL0086318989475"]);
    expect(scanCandidates("1|\\FM-FMPP4508535201|X|OD123456789012345678")).toContain("OD123456789012345678");
    expect(scanCandidates("12")).toEqual([]);
  });

  it("marks only open orders that are not packed yet", () => {
    expect(judge([], true).outcome).toBe("unknown");
    expect(judge([line()], true)).toMatchObject({ outcome: "packed", mark: [{ awb: "VL0001" }] });
    expect(judge([line({ mark: "packed" })], true)).toMatchObject({ outcome: "already", mark: [] });
    expect(judge([line({ status: "Cancelled" })], true).outcome).toBe("cancelled");
    expect(judge([line({ status: "Shipped" })], true).outcome).toBe("closed");
    expect(judge([line(), line({ status: "Cancelled" })], true).mark).toHaveLength(1);
  });

  it("asks for the tracking barcode when an order number covers two parcels", () => {
    const two = [line(), line({ sub_order_id: "111111111111_2", awb: "VL0002" })];
    expect(judge(two, false)).toMatchObject({ outcome: "choose", mark: [] });
    expect(judge(two, true).mark).toHaveLength(2);
  });
});

describe("size to pack", () => {
  it("is the one the site sends, else the end of the SKU", () => {
    expect(sizeOf("Free Size", "K-XL")).toBe("Free Size");
    expect(sizeOf(null, "SHIRT-FS01-GREY-FULL-XXL")).toBe("XXL");
    expect(sizeOf(null, "SHIRTDHOTI-CORAL-PINK-40")).toBe("40");
    expect(sizeOf(null, "A-FULL-M, B-HALF-xl")).toBe("M + XL");
    expect(sizeOf(null, "41_kadhi_Jari_Stripes_Maroon")).toBeNull();
    expect(sizeOf(null, null)).toBeNull();
  });
});

describe("sleeve to pack", () => {
  it("comes from the SKU, else the title, and only for shirts", () => {
    expect(sleeveOf("VSETT-PLUM-FULL-A-44", "Men Shirt Dhoti Set")).toBe("Full sleeve");
    expect(sleeveOf("VS-HS-03", "Half Sleeve Mustard Yellow Shirt")).toBe("Half sleeve");
    expect(sleeveOf("VS-FS6-05", "Full-Sleeve Cotton Shirt")).toBe("Full sleeve");
    expect(sleeveOf("39 half and top saree Purple", "Banarasi Silk Saree")).toBeNull();
    expect(sleeveOf("SHIRTDHOTI-CORAL-PINK-40", "Men Shirt Dhoti Set")).toBeNull();
  });
});
