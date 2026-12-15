import { normalizeDate, normalizeTime } from "./dates.js";
import { imageUrl } from "./images.js";
import type { OrderPatch } from "./types.js";

/**
 * Reads Flipkart Seller Hub responses: the order lists (shipments) and the
 * cancelled orders list. One patch per Flipkart order id (OD…). Returns and
 * claim pages have no reader yet.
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

export function extractFlipkart(body: unknown): OrderPatch[] {
  const root = obj(body);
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
