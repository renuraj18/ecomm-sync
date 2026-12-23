import { normalizeDate, normalizeTime } from "./dates.js";
import { imageUrl } from "./images.js";
import type { OrderPatch } from "./types.js";

/**
 * Reads Flipkart Seller Hub responses: the order lists (shipments) and the
 * cancelled orders list, the returns list, the order-wise settlements and the
 * seller protection fund (SPF) claims. One patch per Flipkart order id (OD…).
 */

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
const ORDER_ID = /^OD\d{10,}$/;

interface Line {
  id: string;
  status: string;
  deliveryStatus?: string;
  returnDate?: string | null;
  returnReceived?: string | null;
  sku: string | null;
  product: string | null;
  qty: number;
  price: number;
  shipmentCode?: string | null;
  orderDate: string | null;
  orderTime: string | null;
  dispatchDate: string | null;
  courier?: string | null;
  awb?: string | null;
  image: string | null;
}

/** Where a shipment has got to, from what happened to it rather than the tab it was read on. */
function shipmentState(s: Obj): { status: string; deliveryStatus?: string; returnDate?: string | null; returnReceived?: string | null } {
  const done = str(s.completedStatus)?.toLowerCase();
  const history = obj(s.statusHistory);
  const items = list(s.shipmentOrderItems);
  if (done === "cancelled" || (items.length && items.every((i) => i.status === "cancelled"))) return { status: "Cancelled" };
  if (done === "returned" || history.returnCreatedTime) {
    return {
      status: history.returnCompletedTime ? "Returned" : "Return in transit",
      returnDate: normalizeDate(history.returnCreatedTime),
      returnReceived: normalizeDate(history.returnCompletedTime),
    };
  }
  if (done === "delivered" || history.deliveredTime) return { status: "Shipped", deliveryStatus: "Delivered" };
  if (done === "shipped" || history.shippedTime || history.dispatchTime) return { status: "Shipped" };
  // Pending is only "To Accept". Once accepted (To Pack, To Dispatch) it waits for pickup.
  if (history.acceptedTime || history.readyToDispatchTime) return { status: "Ready to Ship" };
  return { status: "Pending" };
}

function shipmentLines(s: Obj): Line[] {
  const id = str(s.orderId) ?? str(list(s.shipmentOrderItems)[0]?.orderId);
  if (!id || !ORDER_ID.test(id)) return [];
  const specs = list(obj(s.shipmentContents).shipmentGroupSpecs);
  const products = specs.map((x) => obj(obj(x.listing).product));
  const tracking = obj(s.tracking);
  return [
    {
      id,
      ...shipmentState(s),
      sku: products.map((p) => str(p.sku)).filter(Boolean).join(", ") || null,
      product: products.map((p) => str(p.title)).filter(Boolean).join(", ") || null,
      qty: specs.reduce((n, x) => n + num(x.quantity), 0),
      price: num(s.sellerPrice), // "Sold At"; Flipkart sends 0 once cancelled
      orderDate: normalizeDate(s.creationTime),
      orderTime: normalizeTime(s.creationTime),
      dispatchDate: normalizeDate(s.dispatchByDate),
      courier: str(tracking.courierName),
      awb: str(tracking.trackingId),
      shipmentCode: str(s.internalId),
      image: products.map((p) => imageUrl(p.primaryImageUrl)).find(Boolean) ?? null,
    },
  ];
}

function cancelledLine(i: Obj): Line[] {
  const id = str(i.orderId);
  if (!id || !ORDER_ID.test(id) || str(i.status)?.toLowerCase() !== "cancelled") return [];
  return [
    {
      id,
      status: "Cancelled",
      sku: str(i.sku),
      product: str(i.title),
      qty: num(i.quantity),
      price: num(i.totalPrice) * (num(i.quantity) || 1),
      orderDate: normalizeDate(i.orderDate),
      orderTime: normalizeTime(i.orderDate),
      dispatchDate: null,
      image: imageUrl(obj(i.productImages).image_url),
    },
  ];
}

/** "DIFFERENT_COLOR_RECEIVED" -> "Different color received" */
const words = (v: string | null) => (v ? v.charAt(0).toUpperCase() + v.slice(1).toLowerCase().replace(/_/g, " ") : null);

/**
 * The returns list. The order lists show an order a customer sent back as delivered, so this is
 * the only place that says it was returned, and the only one that tells the two kinds apart.
 */
function returnPatch(item: Obj): OrderPatch | null {
  const r = obj(item.data);
  const id = str(obj(item.order_id).orderId);
  const customer = r.return_type === "customer_return";
  if (!id || !ORDER_ID.test(id) || (!customer && r.return_type !== "courier_return")) return null;
  const shipment = str(r.shipment_status);
  const back = shipment === "delivered";
  const reason = customer ? words(str(list(r.order_items)[0]?.sub_reason)) : null;
  const raised = normalizeDate(r.created_date) ?? normalizeDate(r.approved_date);
  const received = back ? normalizeDate(r.completed_date) : null;
  const expected = normalizeDate(r.promise_date);
  const tracking = str(r.tracking_id);
  return {
    platform: "Flipkart",
    subOrderId: id,
    knownOnly: true,
    status: back ? "Returned" : shipment === "lost" ? "Return lost" : "Return in transit",
    returnType: customer ? `Customer return${reason ? ` (${reason})` : ""}` : "Courier return (RTO)",
    ...(raised ? { returnDate: raised } : {}),
    ...(received ? { returnReceived: received } : {}),
    ...(expected ? { returnExpected: expected } : {}),
    // A customer's return comes back under its own tracking number: a scan of it finds the order.
    ...(customer && tracking ? { shipmentCode: tracking } : {}),
  };
}

/** Flipkart gives back the sale, so what it settles on a returned order is below zero by its charges (fees and their GST). */
function settlementPatches(rows: Obj[]): OrderPatch[] {
  const cost = new Map<string, number>();
  for (const r of rows) {
    const id = str(r.orderId);
    if (!id || !ORDER_ID.test(id) || r.status !== "RETURNED" || r.kind !== "Return" || typeof r.settled !== "number") continue;
    cost.set(id, (cost.get(id) ?? 0) - r.settled);
  }
  return [...cost].map(([subOrderId, c]) => ({ platform: "Flipkart", subOrderId, knownOnly: true, returnCharge: Math.max(0, Math.round(c * 100) / 100) }));
}

/**
 * A seller protection fund claim, raised on a returned order. Flipkart shows an amount on rejected
 * claims too, so it is kept only for approved ones.
 */
function claimPatch(c: Obj): OrderPatch | null {
  const id = str(c.order_id);
  const word = str(c.status);
  if (!id || !ORDER_ID.test(id) || !word) return null;
  const status = /approv/i.test(word) && !/not|dis|un/i.test(word) ? "Approved" : /reject|not_|disapprov|clos|cancel|expire/i.test(word) ? "Rejected" : "Open";
  const amount = status === "Approved" && num(c.approved_amount) > 0 ? num(c.approved_amount) : null;
  const ticket = str(c.claim_id);
  const reason = str(c.reason_code_display);
  const customer = c.return_type === "customer_return";
  const updated = str(c.updated_at) ?? "";
  return {
    platform: "Flipkart",
    subOrderId: id,
    // A claim can be on an order from before the sync began: it is added, so its money still counts.
    itemFallback: { sku: str(c.sku), product: str(c.product_details), qty: num(c.seller_requested_quantity) || null },
    priceFallback: num(c.total_price) || null,
    image: imageUrl(c.product_image),
    ...(customer || c.return_type === "courier_return" ? { returnTypeFallback: customer ? "Customer return" : "Courier return (RTO)" } : {}),
    status: `Claim ${status.toLowerCase()}`,
    claimRaised: "Yes",
    claimDate: normalizeDate(c.created_at),
    claimStatus: `${status}${ticket ? ` (claim ${ticket})` : ""}${amount ? `; Rs ${amount} approved` : ""}`,
    claim: {
      ticket, status, issue: reason, reply: null, reopenTill: null, canReopen: false, updated,
      amount, decided: status === "Open" ? null : normalizeDate(updated),
    },
  };
}

export function extractFlipkart(body: unknown): OrderPatch[] {
  const root = obj(body);
  if (root.orderSettlements) return settlementPatches(list(root.orderSettlements));
  const returned = list(obj(obj(root.data).response).return_item_list);
  if (returned.length) return returned.map(returnPatch).filter((p): p is OrderPatch => p !== null);
  const claims = list(obj(obj(root.data).getSpfClaims).claims);
  if (claims.length) return claims.map(claimPatch).filter((p): p is OrderPatch => p !== null);
  const groups = list(obj(obj(root.data).filteredShipmentGroups).shipmentGroups);
  const lines = [
    ...groups.flatMap((g) => list(g.shipments).flatMap(shipmentLines)),
    ...list(root.items).flatMap((x) => list(x.orderItems).flatMap(cancelledLine)),
  ];
  const orders = new Map<string, Line[]>();
  for (const l of lines) orders.set(l.id, [...(orders.get(l.id) ?? []), l]);
  return [...orders].map(([id, all]) => {
    // Cancelled lines don't decide the status of an order that still has live ones.
    const live = all.filter((l) => l.status !== "Cancelled");
    const used = live.length ? live : all;
    const first = used[0]!;
    const image = used.map((l) => l.image).find(Boolean);
    const join = (values: (string | null)[]) => [...new Set(values.filter(Boolean))].join(", ") || null;
    return {
      platform: "Flipkart",
      subOrderId: id,
      sku: join(used.map((l) => l.sku)),
      product: join(used.map((l) => l.product)),
      qty: used.reduce((n, l) => n + l.qty, 0) || null,
      price: used.reduce((n, l) => n + l.price, 0) || null,
      orderDate: first.orderDate,
      ...(first.orderTime ? { orderTime: first.orderTime } : {}),
      dispatchDate: first.dispatchDate,
      status: first.status,
      deliveryStatus: first.deliveryStatus ?? null,
      ...(first.returnDate ? { returnDate: first.returnDate } : {}),
      ...(first.returnReceived ? { returnReceived: first.returnReceived } : {}),
      courier: first.courier ?? null,
      awb: first.awb ?? null,
      ...(first.shipmentCode ? { shipmentCode: first.shipmentCode } : {}),
      ...(image ? { image } : {}),
    };
  });
}
