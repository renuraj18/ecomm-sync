import { normalizeDate, normalizeTime } from "./dates.js";
import { imageUrl } from "./images.js";
import type { OrderPatch } from "./types.js";

/**
 * Reads Amazon Seller Central responses (Easy Ship order search and the
 * seller-fulfilled returns list). One patch per Amazon order id; an order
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

function returnPatch(r: Obj): OrderPatch | null {
  const info = obj(r.orderInfo);
  const id = str(obj(info.orderId).value);
  if (!id || !ORDER_ID.test(id)) return null;
  const items = list(r.items);
  const label = obj(r.labelInfo);
  const state = str(obj(r.requestState).value);
  const reason = joined(items.map((i) => str(obj(i.returnReason).value)));
  // The returns list has no item price, only the order's total value.
  const total = num(obj(info.totalOrderValue).currencyValue);
  return {
    platform: "Amazon",
    subOrderId: id,
    sku: joined(items.map((i) => str(obj(i.merchantSKU).value))),
    product: joined(items.map((i) => str(obj(i.product).value))),
    qty: items.reduce((n, i) => n + num(i.returnQuantity), 0) || null,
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

export function extractAmazon(body: unknown): OrderPatch[] {
  const root = obj(body);
  const detail = root.order ? [detailPatch(obj(root.order))] : [];
  return [...list(root.orders).map(orderPatch), ...list(root.returnRequests).map(returnPatch), ...detail].filter(
    (p): p is OrderPatch => p !== null,
  );
}
