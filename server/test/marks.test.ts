import { describe, expect, it } from "vitest";
import { judge, scanCandidates, type Scanned } from "../src/marks.js";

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
