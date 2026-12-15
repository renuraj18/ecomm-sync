import { describe, expect, it } from "vitest";
import { cleanTags, judgeReceive, type ReturnLine } from "../src/return-checks.js";

const line = (over: Partial<ReturnLine> = {}): ReturnLine => ({
  firm: "F", platform: "Meesho", sub_order_id: "1_1", sku: "S", product: null, size: "M", qty: 1, status: "Return in transit",
  return_type: "Courier return (RTO)", awb: "A", courier: null, image: null, charge: 0, received_at: null, received_by: null, note: null, tags: null, ...over,
});

describe("scanning returns in", () => {
  it("marks every return line of the parcel not yet received", () => {
    const r = judgeReceive([line(), line({ sub_order_id: "1_2" }), line({ sub_order_id: "1_3", received_at: "x" })]);
    expect(r.outcome).toBe("done");
    expect(r.mark.map((l) => l.sub_order_id)).toEqual(["1_1", "1_2"]);
  });
  it("says so when it was scanned in already", () => {
    expect(judgeReceive([line({ received_at: "2026-12-15T05:00:00Z" })]).outcome).toBe("already");
  });
  it("flags an order with no return", () => {
    expect(judgeReceive([line({ status: "Shipped", return_type: null })]).outcome).toBe("notreturn");
    expect(judgeReceive([line({ status: "Cancelled" })]).outcome).toBe("notreturn");
  });
  it("asks which one when a typed SKU matches returns of different orders", () => {
    expect(judgeReceive([line(), line({ sub_order_id: "2_1" })], true).outcome).toBe("choose");
    expect(judgeReceive([line()], true).outcome).toBe("done");
  });
  it("finds nothing", () => {
    expect(judgeReceive([]).outcome).toBe("unknown");
  });
  it("keeps only known quick notes", () => {
    expect(cleanTags(["Damaged", "Damaged", "hack", 3])).toEqual(["Damaged"]);
    expect(cleanTags("Damaged")).toEqual([]);
  });
});
