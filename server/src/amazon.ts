import { normalizeDate, normalizeTime } from "./dates.js";
import { imageUrl } from "./images.js";
import type { OrderPatch } from "./types.js";

/**
 * Reads Amazon Seller Central responses (Easy Ship order search, the
 * seller-fulfilled returns list and SAFE-T claims). One patch per Amazon order id; an order
 * with several items lists their SKUs and adds up quantity and price.
 */

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() && v !== "None" ? v.trim() : null);
const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
const joined = (values: (string | null)[]) => [...new Set(values.filter(Boolean))].join(", ") || null;
/** "PendingRefund" -> "Pending Refund" */
const words = (v: string | null) => v?.replace(/([a-z])([A-Z])/g, "$1 $2") ?? null;
const ORDER_ID = /^\d{3}-\d{7}-\d{7}$/;
const placed = (value: unknown) => {
  const orderTime = normalizeTime(value);
  return orderTime ? { orderTime } : {};
};
/** The first item's photo stands for the order. */
const photo = (items: Obj[], key: string) => {
  const image = items.map((i) => imageUrl(i[key])).find(Boolean);
  return image ? { image } : {};
};

/** Amazon's order status as the status the rest of the system uses. */
export function amazonStatus(value: string | null): string | null {
  const s = (value ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (!s) return null;
  if (s.includes("cancel")) return "Cancelled";
  if (s.includes("waitingforpickup")) return "Ready to Ship";
  if (s === "unshipped" || s.startsWith("pending")) return "Pending";
  if (/shipped|pickedup|delivered|intransit|outfordelivery/.test(s)) return "Shipped";
  return null;
}

function orderPatch(o: Obj): OrderPatch | null {
  const id = str(o.amazonOrderId);
  if (!id || !ORDER_ID.test(id)) return null;
  const items = list(o.orderItems);
  // A cancelled line has quantityOrdered 0 and the count in quantityCanceled.
  const quantity = (i: Obj) => num(i.quantityOrdered) || num(i.quantityCanceled);
  const qty = items.reduce((n, i) => n + quantity(i), 0);
  const price = items.reduce((n, i) => n + num(obj(i.unitPrice).Amount) * quantity(i), 0);
  return {
    platform: "Amazon",
    subOrderId: id,
    sku: joined(items.map((i) => str(i.sellerSku))),
    product: joined(items.map((i) => str(i.productName))),
    qty: qty || null,
    price: price || null,
    orderDate: normalizeDate(o.orderDate),
    ...placed(o.orderDate),
    dispatchDate: normalizeDate(o.latestShipDate), // ship-by date
    status: amazonStatus(str(o.orderFulfillmentStatus)),
    ...photo(items, "imageUrl"),
  };
}

const returnOrderId = (r: Obj): string | null => str(obj(obj(r.orderInfo).orderId).value);

/** `ofOrder`: every return request of the same order on this list. Two items can come back as two requests. */
function returnPatch(r: Obj, ofOrder: Obj[]): OrderPatch | null {
  const info = obj(r.orderInfo);
  const id = returnOrderId(r);
  if (!id || !ORDER_ID.test(id)) return null;
  const items = list(r.items);
  // An item can be on two requests (a second request for the same saree): count it once.
  const back = [...new Map(ofOrder.flatMap((x) => list(x.items)).map((i, n) => [str(i.orderItemId) ?? String(n), i])).values()];
  const label = obj(r.labelInfo);
  const state = str(obj(r.requestState).value);
  const reason = joined(items.map((i) => str(obj(i.returnReason).value)));
  // The returns list has no item price, only the order's total value.
  const total = num(obj(info.totalOrderValue).currencyValue);
  return {
    platform: "Amazon",
    subOrderId: id,
    // Only what came back, which can be less than what was ordered.
    itemFallback: {
      sku: joined(back.map((i) => str(obj(i.merchantSKU).value))),
      product: joined(back.map((i) => str(obj(i.product).value))),
      qty: back.reduce((n, i) => n + num(i.returnQuantity), 0) || null,
    },
    priceFallback: total > 0 ? total : null,
    orderDate: normalizeDate(r.orderDate),
    ...placed(r.orderDate),
    status: r.closeDate ? "Returned" : "Return requested",
    returnDate: normalizeDate(r.returnRequestDate),
    ...(r.closeDate ? { returnReceived: normalizeDate(r.closeDate) } : {}),
    returnType: `Customer return${reason ? ` (${reason})` : ""}`,
    deliveryStatus: words(state),
    courier: str(label.carrierName),
    awb: str(obj(label.carrierTrackingId).value),
    ...photo(items, "productImageLink"),
  };
}

/**
 * The order page (orders-api/order/<id>): its tracking number, which the label
 * scan matches. The list does not carry it.
 */
function detailPatch(order: Obj): OrderPatch | null {
  const id = str(order.amazonOrderId);
  if (!id || !ORDER_ID.test(id)) return null;
  const awb = str(list(order.packages)[0]?.TrackingId);
  return awb ? { platform: "Amazon", subOrderId: id, awb } : null;
}

const DAY_MS = 86_400_000;

/**
 * What Amazon kept on each refunded order, from its payment entries: shipping, and on a customer's
 * return also the refund commission and closing fee. When the order was never delivered, Amazon
 * gives back the whole sale and its fees, shipping too (an entry of its own, of the same kind as the
 * charge). Those returns are not on Amazon's returns list, so this is the only place that shows them.
 */
function chargePatches(rows: Obj[], from: number): OrderPatch[] {
  const orders = new Map<string, Obj[]>();
  for (const r of rows) {
    const id = str(r.orderId);
    if (id && ORDER_ID.test(id)) orders.set(id, [...(orders.get(id) ?? []), r]);
  }
  return [...orders].flatMap(([id, all]): OrderPatch[] => {
    const of = (kind: string) => all.filter((r) => r.kind === kind);
    const sum = (some: Obj[], key: string) => some.reduce((n, r) => n + num(r[key]), 0);
    const paid = of("Order Payment"), refunds = of("Refund");
    // At the start of the dates read, an order's earlier entries can be missing.
    if (!paid.length || !refunds.length || Math.min(...all.map((r) => num(r.at))) < from + 7 * DAY_MS) return [];
    const shipping = [...of("Amazon Easy Ship Charges"), ...of("Service Fees")];
    const settled = [...paid, ...refunds];
    const undelivered = Math.abs(sum(settled, "goods")) < 1 && Math.abs(sum(settled, "fees")) < 1;
    return [{
      platform: "Amazon",
      subOrderId: id,
      knownOnly: true,
      returnCharge: Math.max(0, Math.round(-sum([...settled, ...shipping], "fees") * 100) / 100),
      ...(undelivered ? { status: "Return in transit", returnTypeFallback: "Courier return (RTO)", returnDate: normalizeDate(Math.max(...refunds.map((r) => num(r.at)))) } : {}),
    }];
  });
}

/** "Sat, Oct 24, 2026, 04:25 pm" (India time) -> 24-Oct-2026 */
function claimDay(value: unknown): string | null {
  const m = str(value)?.match(/([A-Za-z]{3}) (\d{1,2}), (\d{4})/);
  return m ? normalizeDate(`${m[2]} ${m[1]} ${m[3]}`) : null;
}

/** A SAFE-T claim, from the list on Amazon's claims page. The money given is only on granted ones. */
function claimPatch(c: Obj): OrderPatch | null {
  const id = str(c.orderId);
  const word = str(c.status);
  if (!id || !ORDER_ID.test(id) || !word) return null;
  const status = /grant/i.test(word) ? "Approved" : /den|reject|clos/i.test(word) ? "Rejected" : "Open";
  const paid = num(String(c.paid ?? "").replace(/[^\d.]/g, ""));
  const amount = status === "Approved" && paid > 0 ? paid : null;
  const ticket = str(c.claimId);
  const raised = claimDay(c.raised);
  const decided = status === "Open" ? null : claimDay(c.decided);
  return {
    platform: "Amazon",
    subOrderId: id,
    itemFallback: { sku: null, product: str(c.product), qty: num(c.qty) || null },
    status: `Claim ${status.toLowerCase()}`,
    claimRaised: "Yes",
    claimDate: raised,
    claimStatus: `${status}${ticket ? ` (claim ${ticket})` : ""}${amount ? `; Rs ${amount} approved` : ""}`,
    claim: {
      ticket, status, issue: str(c.reason), reply: null, reopenTill: null, canReopen: false,
      updated: "", // Amazon shows no change time: the latest read stands
      amount, decided,
    },
  };
}

export function extractAmazon(body: unknown): OrderPatch[] {
  const root = obj(body);
  if (root.safetClaims) return list(root.safetClaims).map(claimPatch).filter((p): p is OrderPatch => p !== null);
  if (root.orderCharges) return chargePatches(list(root.orderCharges), num(root.from));
  const returns = list(root.returnRequests);
  const detail = root.order ? [detailPatch(obj(root.order))] : [];
  return [...list(root.orders).map(orderPatch), ...returns.map((r) => returnPatch(r, returns.filter((x) => returnOrderId(x) === returnOrderId(r)))), ...detail].filter(
    (p): p is OrderPatch => p !== null,
  );
}
