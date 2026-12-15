import { describe, expect, it } from "vitest";
import { composeNotes, emptyOrder, mergeOrder } from "../src/merge.js";
import { buildSheetPlan, columnLetter, encode } from "../src/sheet-plan.js";

const HEADER = [
  "Date", "Firm", "Platform", "Sub-order ID", "SKU ID", "Product", "Size", "Qty", "Price (Rs)", "Dispatch Date",
  "Status", "Notes", "Delivery Status", "Return Type", "Courier Return Charge (Rs)", "Customer Return Charge (Rs)",
  "Claim Raised", "Claim Status",
];

describe("mergeOrder", () => {
  it("lets a Ready to Ship read move a provisional Shipped back, but not a real one", () => {
    let o = emptyOrder("Shanthi Boutique", "Y_1");
    o = mergeOrder(o, { subOrderId: "Y_1", status: "Ready to Ship" }).row;
    o = { ...o, status: "Shipped", statusRank: 2 }; // as markLeftReady leaves it
    expect(mergeOrder(o, { subOrderId: "Y_1", status: "Ready to Ship" }).row.status).toBe("Ready to Ship");
    const real = { ...o, status: "Shipped", statusRank: 3 };
    expect(mergeOrder(real, { subOrderId: "Y_1", status: "Ready to Ship" }).row.status).toBe("Shipped");
  });
  it("never lets a 0 price from a return or cancelled list replace a real price", () => {
    let o = mergeOrder(emptyOrder("F", "Z_1"), { subOrderId: "Z_1", status: "Shipped", price: 650 }).row;
    const back = mergeOrder(o, { subOrderId: "Z_1", status: "Return in transit", price: 0 });
    expect(back.row.price).toBe(650);
    expect(back.row.status).toBe("Return in transit");
    o = mergeOrder(emptyOrder("F", "Z_2"), { subOrderId: "Z_2", status: "Return in transit", price: 0 }).row;
    expect(o.price).toBeNull();
  });
  it("moves status forward only", () => {
    let o = emptyOrder("Key2Global", "X_1");
    o = mergeOrder(o, { subOrderId: "X_1", status: "Shipped", courier: "Valmo" }).row;
    const back = mergeOrder(o, { subOrderId: "X_1", status: "Pending", price: 699 });
    expect(back.row.status).toBe("Shipped");
    expect(back.row.price).toBe(699);
    expect(back.changed).toBe(true);
  });
  it("lets Cancelled replace Pending and clears Breaching Soon once shipped", () => {
    let o = mergeOrder(emptyOrder("F", "Y"), { subOrderId: "Y", status: "Pending", breaching: true }).row;
    expect(o.breaching).toBe(true);
    o = mergeOrder(o, { subOrderId: "Y", status: "Shipped" }).row;
    expect(o.breaching).toBe(false);
    const c = mergeOrder(mergeOrder(emptyOrder("F", "Z"), { subOrderId: "Z", status: "Pending" }).row, {
      subOrderId: "Z",
      status: "Cancelled",
    });
    expect(c.row.status).toBe("Cancelled");
  });
  it("reports no change when nothing is new", () => {
    const o = mergeOrder(emptyOrder("F", "Q"), { subOrderId: "Q", status: "Pending", sku: "S" }).row;
    expect(mergeOrder(o, { subOrderId: "Q", status: "Pending", sku: "S" }).changed).toBe(false);
  });
});

describe("encode", () => {
  it("keeps number-looking text as text", () => {
    expect(encode("text", "00123")).toBe("'00123");
    expect(encode("text", "=SUM(A1)")).toBe("'=SUM(A1)");
    expect(encode("text", "VS-FS-23")).toBe("VS-FS-23");
    expect(encode("number", "699")).toBe(699);
  });
  it("names columns", () => {
    expect(columnLetter(0)).toBe("A");
    expect(columnLetter(17)).toBe("R");
    expect(columnLetter(26)).toBe("AA");
  });
});

describe("buildSheetPlan", () => {
  const sheet = [
    HEADER,
    ["26-Nov-2026", "Key2Global", "Meesho", "357217363061089932_1", "VESTI-1", "Vesti", "XXL", "1", "699", "27-Nov-2026", "Pending", "Breaching Soon"],
    ["26-Nov-2026", "Key2Global", "Meesho", "OLD_1", "SKU-OLD", "Saree", "Free Size", "1", "999", "", "Shipped", "Packed by Ravi"],
  ];

  it("updates changed cells, keeps manual notes, appends new orders", () => {
    const shipped = {
      ...mergeOrder(emptyOrder("Key2Global", "357217363061089932_1"), {
        subOrderId: "357217363061089932_1",
        status: "Shipped",
        courier: "Delhivery",
      }).row,
      sheetNotes: "Breaching Soon",
    };
    const manual = mergeOrder(emptyOrder("Key2Global", "OLD_1"), { subOrderId: "OLD_1", status: "Shipped", courier: "Valmo" }).row;
    const fresh = mergeOrder(emptyOrder("Key2Global", "NEW_1"), {
      subOrderId: "NEW_1",
      status: "Pending",
      sku: "00123",
      qty: 1,
      price: 799,
      orderDate: "26-Nov-2026",
    }).row;

    const plan = buildSheetPlan(sheet, [shipped, manual, fresh], "Key2Global", "26-Nov-2026");

    // Row 2: status Pending -> Shipped (col K = 10) and notes (col L = 11) replaced because the
    // server wrote them last time.
    expect(plan.updates).toContainEqual({ row: 2, col: 10, value: "Shipped" });
    expect(plan.updates).toContainEqual({ row: 2, col: 11, value: "Delhivery" });
    // Row 3: notes were typed by hand, so they stay.
    expect(plan.updates.filter((u) => u.row === 3)).toEqual([]);
    expect(plan.notesWritten.get("OLD_1")).toBeNull();
    // New order appended with text kept as text and Date filled.
    expect(plan.appends).toHaveLength(1);
    expect(plan.appends[0]!.slice(0, 11)).toEqual([
      "26-Nov-2026", "Key2Global", "Meesho", "NEW_1", "'00123", "", "", 1, 799, "", "Pending",
    ]);
    expect(plan.missingColumns).toEqual([]);
  });

  it("matches an id sent without the _1 suffix to the sheet's row", () => {
    const bare = mergeOrder(emptyOrder("Key2Global", "357217363061089932"), {
      subOrderId: "357217363061089932",
      status: "Ready to Ship",
    }).row;
    const plan = buildSheetPlan(sheet, [bare], "Key2Global", "26-Nov-2026");
    expect(plan.appends).toEqual([]);
    expect(plan.updates).toContainEqual({ row: 2, col: 10, value: "Ready to Ship" });
  });

  it("does not touch rows that already match", () => {
    const same = mergeOrder(emptyOrder("Key2Global", "OLD_1"), {
      subOrderId: "OLD_1",
      status: "Shipped",
      sku: "SKU-OLD",
      price: 999,
    }).row;
    expect(buildSheetPlan(sheet, [same], "Key2Global", "26-Nov-2026").updates).toEqual([]);
  });

  it("changes only the status of an order already in the sheet; its price and details stay", () => {
    // Row 2 has price 699, SKU VESTI-1, size XXL, dispatch 27-Nov-2026, status Pending.
    const moved = mergeOrder(emptyOrder("Key2Global", "357217363061089932_1"), {
      subOrderId: "357217363061089932_1",
      status: "Shipped",
      price: 750,
      sku: "VESTI-NEW",
      product: "Renamed product",
      size: "XL",
      dispatchDate: "30-Nov-2026",
      returnType: "Courier return (RTO)",
    }).row;
    const plan = buildSheetPlan(sheet, [{ ...moved, sheetNotes: "Breaching Soon" }], "Key2Global", "26-Nov-2026");
    const cols = plan.updates.map((u) => HEADER[u.col]);
    expect(cols).toContain("Status");
    expect(cols).toContain("Return Type");
    for (const fixed of ["Price (Rs)", "SKU ID", "Product", "Size", "Dispatch Date", "Date", "Qty", "Firm"]) {
      expect(cols).not.toContain(fixed);
    }
    expect(plan.appends).toEqual([]);
  });

  it("writes every column for a new order", () => {
    const fresh = mergeOrder(emptyOrder("Key2Global", "NEW_99"), {
      subOrderId: "NEW_99",
      status: "Pending",
      sku: "SKU-9",
      product: "New saree",
      size: "Free Size",
      qty: 1,
      price: 899,
      dispatchDate: "28-Nov-2026",
    }).row;
    const row = buildSheetPlan(sheet, [fresh], "Key2Global", "26-Nov-2026").appends[0]!;
    expect(row.slice(0, 11)).toEqual([
      "26-Nov-2026", "Key2Global", "Meesho", "NEW_99", "SKU-9", "New saree", "Free Size", 1, 899, "28-Nov-2026", "Pending",
    ]);
  });
});

describe("composeNotes", () => {
  it("joins courier, ad and breaching", () => {
    const o = { ...emptyOrder("F", "A"), courier: "Valmo", awb: "VL1", adOrder: true, breaching: true };
    expect(composeNotes(o)).toBe("Valmo AWB VL1; Ad order; Breaching Soon");
  });
});

describe("a cancelled order stays cancelled", () => {
  // Shipped and Cancelled share a rank, so a stale Shipped read used to undo a cancel: counts flipped during a sync.
  it("ignores a Shipped or Pending read of a cancelled order", () => {
    let o = mergeOrder(emptyOrder("F", "C_1"), { subOrderId: "C_1", status: "Ready to Ship" }).row;
    o = mergeOrder(o, { subOrderId: "C_1", status: "Cancelled" }).row;
    expect(mergeOrder(o, { subOrderId: "C_1", status: "Shipped" }).row.status).toBe("Cancelled");
    expect(mergeOrder(o, { subOrderId: "C_1", status: "Pending" }).row.status).toBe("Cancelled");
    expect(mergeOrder(o, { subOrderId: "C_1", status: "Shipped" }).changed).toBe(false);
  });

  it("still lets a shipped order be cancelled later", () => {
    const shipped = mergeOrder(emptyOrder("F", "C_2"), { subOrderId: "C_2", status: "Shipped" }).row;
    expect(mergeOrder(shipped, { subOrderId: "C_2", status: "Cancelled" }).row.status).toBe("Cancelled");
  });
});
