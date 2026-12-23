import { statusRank } from "./extract.js";
import type { OrderPatch, OrderRow } from "./types.js";

export function emptyOrder(firm: string, subOrderId: string): OrderRow {
  return {
    platform: "Meesho",
    firm,
    subOrderId,
    sku: null,
    product: null,
    size: null,
    qty: null,
    price: null,
    orderDate: null,
    dispatchDate: null,
    status: null,
    statusRank: 0,
    courier: null,
    awb: null,
    adOrder: false,
    breaching: false,
    deliveryStatus: null,
    returnType: null,
    courierReturnCharge: null,
    customerReturnCharge: null,
    claimRaised: null,
    claimStatus: null,
    claimDate: null,
    sheetNotes: null,
  };
}

const VALUE_FIELDS = [
  "sku",
  "product",
  "size",
  "qty",
  "price",
  "orderDate",
  "dispatchDate",
  "courier",
  "awb",
  "deliveryStatus",
  "returnType",
  "courierReturnCharge",
  "customerReturnCharge",
  "claimRaised",
  "claimStatus",
  "claimDate",
] as const;

/**
 * Applies a patch to an order. Known values replace old ones, unknown values
 * leave them alone, and the status only moves forward (a Shipped order seen
 * again on an old Pending capture stays Shipped).
 */
export function mergeOrder(current: OrderRow, patch: OrderPatch): { row: OrderRow; changed: boolean } {
  const row: OrderRow = { ...current, platform: patch.platform ?? current.platform };
  let changed = false;
  for (const key of VALUE_FIELDS) {
    const v = patch[key];
    if (v === undefined || v === null || v === "") continue;
    // Return and cancelled lists report a price of 0: that is "not shown", not a
    // real price, so it never replaces one.
    if (key === "price" && v === 0) continue;
    if (row[key] !== v) {
      (row as unknown as Record<string, unknown>)[key] = v;
      changed = true;
    }
  }
  if (patch.priceFallback && patch.priceFallback > 0 && !row.price) {
    row.price = patch.priceFallback;
    changed = true;
  }
  for (const key of ["sku", "product", "qty"] as const) {
    const v = patch.itemFallback?.[key];
    if (!v || row[key]) continue;
    (row as unknown as Record<string, unknown>)[key] = v;
    changed = true;
  }
  if (patch.returnTypeFallback && !row.returnType) {
    row.returnType = patch.returnTypeFallback;
    changed = true;
  }
  // Kept only once the return type is known (the returns lists are read before the payment pages).
  if (typeof patch.returnCharge === "number" && row.returnType) {
    const key = row.returnType.startsWith("Courier return") ? "courierReturnCharge" : "customerReturnCharge";
    if (row[key] !== patch.returnCharge) {
      row[key] = patch.returnCharge;
      changed = true;
    }
  }
  if (patch.adOrder && !row.adOrder) {
    row.adOrder = true;
    changed = true;
  }
  if (patch.status) {
    const rank = statusRank(patch.status);
    // A cancelled order stays cancelled: an older Shipped or Pending read (same rank as Cancelled) must not undo it.
    const undoesCancel = row.status === "Cancelled" && patch.status !== "Cancelled";
    if (!undoesCancel && rank >= row.statusRank && patch.status !== row.status) {
      row.status = patch.status;
      row.statusRank = rank;
      changed = true;
    }
  }
  // "Breaching Soon" only matters while the order still has to ship.
  const breaching = Boolean(patch.breaching) && row.statusRank <= 2;
  if (patch.status && breaching !== row.breaching) {
    row.breaching = breaching;
    changed = true;
  }
  if (row.statusRank > 2 && row.breaching) {
    row.breaching = false;
    changed = true;
  }
  return { row, changed };
}

/** The Notes text the server writes: courier and AWB, Ad order, Breaching Soon. */
export function composeNotes(row: OrderRow): string {
  const parts: string[] = [];
  if (row.courier) parts.push(row.awb ? `${row.courier} AWB ${row.awb}` : row.courier);
  if (row.adOrder) parts.push("Ad order");
  if (row.breaching) parts.push("Breaching Soon");
  return parts.join("; ");
}
