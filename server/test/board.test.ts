import { describe, expect, it } from "vitest";
import { checkReason, partnerOf, shapeBoard, type BoardRow } from "../src/board.js";

const row = (extra: Partial<BoardRow> = {}): BoardRow => ({
  firm: "A", platform: "Meesho", sub_order_id: "1_1", sku: "K-XL", status: "Ready to Ship", courier: "Valmo", dispatch_date: "09-Dec-2026", ...extra,
});

describe("needs a check", () => {
  it("is a label downloaded or scanned before stock was confirmed", () => {
    expect(checkReason(row({ label_downloaded: 1 }))).toBe("Label downloaded · stock not checked");
    expect(checkReason(row({ label_downloaded: 1, stock: "none" }))).toBe("Label downloaded · marked No stock");
    expect(checkReason(row({ refused_at: "2026-12-09T05:00:00Z" }))).toBe("Label scanned · stock not checked");
    expect(checkReason(row({ label_downloaded: 1, stock: "in" }))).toBeNull();
    expect(checkReason(row({ label_downloaded: 0 }))).toBeNull();
  });
});

describe("delivery partner", () => {
  it("is the courier, Amazon's own, or not assigned yet", () => {
    expect(partnerOf({ courier: " Ekart ", platform: "Flipkart" })).toBe("Ekart");
    expect(partnerOf({ courier: null, platform: "Amazon" })).toBe("Amazon");
    expect(partnerOf({ courier: "", platform: "Meesho" })).toBe("Not assigned yet");
  });
});

describe("the board", () => {
  it("counts stages, checks, labels to print and partners", () => {
    const b = shapeBoard([
      row({ sub_order_id: "1" }),
      row({ sub_order_id: "2", stock: "in", label_downloaded: 0 }),
      row({ sub_order_id: "3", stock: "in", label_at: "x", courier: "Ekart" }),
      row({ sub_order_id: "4", stock: "in", label_at: "x", packed_at: "y" }),
      row({ sub_order_id: "5", label_downloaded: 1, courier: null, status: "Pending" }),
      row({ sub_order_id: "6", status: "Cancelled", stock: "in", label_at: "x", packed_at: "y" }),
      row({ sub_order_id: "7", status: "Shipped", stock: "in", label_at: "x", packed_at: "y" }),
    ], "09-Dec-2026");
    expect(b.counts).toMatchObject({ new: 2, stock: 1, label: 1, pack: 1, dispatched: 1, check: 1, toPrint: 1, pull: 1 });
    expect(b.partners).toEqual([
      { name: "Valmo", count: 3, packed: 1 },
      { name: "Ekart", count: 1, packed: 0 },
      { name: "Not assigned yet", count: 1, packed: 0 },
    ]);
    expect(b.orders.find((o) => o.sub_order_id === "1")!.urgency).toBe("today");
    expect(b.orders.find((o) => o.sub_order_id === "7")!.urgency).toBeNull();
  });
});
