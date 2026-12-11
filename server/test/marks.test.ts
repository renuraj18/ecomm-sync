import { describe, expect, it } from "vitest";
import { judge, scanCandidates, sizeOf, sleeveOf, stageOf, type Scanned } from "../src/marks.js";

const line = (extra: Partial<Scanned> = {}): Scanned => ({
  firm: "A", platform: "Flipkart", sub_order_id: "111111111111_1", sku: "K", product: null, size: null, qty: 1,
  status: "Ready to Ship", awb: "VL0001", courier: null, dispatch_date: null, ...extra,
});
const inStock = { stock: "in" };
const labelled = { stock: "in", label_at: "2026-12-09T04:10:00Z" };
const packed = { ...labelled, packed_at: "2026-12-09T05:02:00Z" };

describe("order stage", () => {
  it("goes New, Stock, Label, Pack, with No stock on hold", () => {
    expect(stageOf({ status: "Pending" })).toBe("new");
    expect(stageOf({ status: "Pending", stock: "none" })).toBe("hold");
    expect(stageOf({ status: "Ready to Ship", ...inStock })).toBe("stock");
    expect(stageOf({ status: "Ready to Ship", ...labelled })).toBe("label");
    expect(stageOf({ status: "Ready to Ship", ...packed })).toBe("pack");
  });

  it("puts cancelled and shipped orders out of the workflow", () => {
    expect(stageOf({ status: "Cancelled", ...packed })).toBe("cancelled");
    expect(stageOf({ status: "Shipped", ...packed })).toBe("dispatched");
    expect(stageOf({ status: "Delivered", ...packed })).toBe("closed");
  });
});

describe("scanning a label", () => {
  it("tries a square code's parts as well as the whole", () => {
    expect(scanCandidates(" vl0086318989475 ")).toEqual(["VL0086318989475"]);
    expect(scanCandidates("1|\\FM-FMPP4508535201|X|OD123456789012345678")).toContain("OD123456789012345678");
    expect(scanCandidates("12")).toEqual([]);
  });

  it("first scan moves Stock to Label, and only that", () => {
    expect(judge([], true, "label").outcome).toBe("unknown");
    expect(judge([line(inStock)], true, "label")).toMatchObject({ outcome: "done", move: [{ awb: "VL0001" }] });
    expect(judge([line()], true, "label")).toMatchObject({ outcome: "nostock", move: [] });
    expect(judge([line({ stock: "none" })], true, "label")).toMatchObject({ outcome: "onhold", move: [] });
    expect(judge([line(labelled)], true, "label")).toMatchObject({ outcome: "already", move: [], repeat: [{ awb: "VL0001" }] });
    expect(judge([line(packed)], true, "label").outcome).toBe("already");
  });

  it("second scan moves Label to Pack, never twice", () => {
    expect(judge([line(labelled)], true, "pack")).toMatchObject({ outcome: "done", move: [{ awb: "VL0001" }] });
    expect(judge([line(packed)], true, "pack")).toMatchObject({ outcome: "already", move: [], repeat: [{ awb: "VL0001" }] });
    expect(judge([line(inStock)], true, "pack")).toMatchObject({ outcome: "nolabel", move: [] });
    expect(judge([line()], true, "pack")).toMatchObject({ outcome: "nostock", move: [] });
  });

  it("never packs a Meesho parcel: Meesho's packet scan on its portal does that", () => {
    const meesho = { platform: "Meesho" };
    expect(judge([line({ ...meesho, ...labelled })], true, "pack")).toMatchObject({ outcome: "portal", move: [] });
    expect(judge([line({ ...meesho, ...packed })], true, "pack")).toMatchObject({ outcome: "already", move: [] });
    expect(judge([line({ ...meesho, ...inStock })], true, "pack")).toMatchObject({ outcome: "nolabel", move: [] });
    // The label desk still works for Meesho.
    expect(judge([line({ ...meesho, ...inStock })], true, "label")).toMatchObject({ outcome: "done", move: [{ awb: "VL0001" }] });
  });

  it("never moves cancelled or shipped orders", () => {
    expect(judge([line({ status: "Cancelled", ...labelled })], true, "pack").outcome).toBe("cancelled");
    expect(judge([line({ status: "Shipped", ...labelled })], true, "pack").outcome).toBe("closed");
    expect(judge([line(labelled), line({ status: "Cancelled", ...labelled })], true, "pack").move).toHaveLength(1);
  });

  it("asks for the tracking barcode when an order number covers two parcels", () => {
    const two = [line(labelled), line({ ...labelled, sub_order_id: "111111111111_2", awb: "VL0002" })];
    expect(judge(two, false, "pack")).toMatchObject({ outcome: "choose", move: [] });
    expect(judge(two, true, "pack").move).toHaveLength(2);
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
