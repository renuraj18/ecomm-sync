import { AMAZON_ADS } from "./sites.js";
import { imageUrl } from "./images.js";
import { normalizeDate, normalizeTime } from "./dates.js";
import { extractAmazon } from "./amazon.js";
import { extractFlipkart } from "./flipkart.js";
import type { OrderPatch, PricePatch } from "./types.js";

/**
 * Turns a raw Meesho panel API response into order patches.
 *
 * The panel's response shapes are not documented, so this reads them
 * loosely: any object with a sub-order id is an order line, and its other
 * fields are picked by name. The panel page the response came from decides
 * the status (Pending tab -> Pending, and so on).
 */

export type PageKind =
  | { kind: "orders"; status: string | null }
  | { kind: "returns"; tab: string }
  | { kind: "claims" }
  | { kind: "inventory" }
  | { kind: "ticket" }
  /** Payout pages: never read as order lines. */
  | { kind: "payments" }
  | { kind: "other" };

export function pageKindFromUrl(pageUrl: string): PageKind {
  let path = pageUrl;
  try {
    path = new URL(pageUrl).pathname;
  } catch {
    /* keep as given */
  }
  const p = path.toLowerCase();
  // A support ticket's title is the issue and its status ("Closed") isn't the
  // claim decision; the claims list carries both properly, so tickets are skipped.
  if (/\/support\/ticket/.test(p)) return { kind: "ticket" };
  if (/\/payouts\//.test(p)) return { kind: "payments" };
  const returnTab = p.match(/returntracking-([a-z_-]+)/);
  if (returnTab) return { kind: "returns", tab: returnTab[1]!.replace(/_/g, "-") };
  if (/\/returns?(\/|$)/.test(p)) return { kind: "returns", tab: "unknown" };
  if (/\/claims?(\/|$)/.test(p)) return { kind: "claims" };
  if (/\/inventory(\/|$)/.test(p)) return { kind: "inventory" };
  const tab = p.match(/\/orders\/([a-z_-]+)/);
  if (tab) return { kind: "orders", status: statusFromText(tab[1]!) };
  if (/\/orders?(\/|$)/.test(p)) return { kind: "orders", status: null };
  return { kind: "other" };
}

/** Maps a tab name or a raw status word to the sheet's order statuses. */
export function statusFromText(text: string): string | null {
  const t = text.toLowerCase().replace(/[_-]+/g, " ");
  if (/cancel/.test(t)) return "Cancelled";
  if (/ready to ship|readytoship|\brts\b|packed|manifest/.test(t)) return "Ready to Ship";
  if (/pending|new order|to accept|accepted/.test(t)) return "Pending";
  if (/shipped|in transit|dispatched|delivered|out for delivery/.test(t)) return "Shipped";
  return null;
}

const RETURN_STATUS: Record<string, string> = {
  "in-transit": "Return in transit",
  "intransit": "Return in transit",
  "out-for-delivery": "Return in transit",
  "outfordelivery": "Return in transit",
  "ofd-reverse": "Return in transit",
  delivered: "Returned",
  "completed-delivered": "Returned",
  lost: "Return lost",
  "completed-lost": "Return lost",
  "reverse-disposed": "Return disposed",
  "no-return-no-charge": "Return cancelled (no charge)",
  noreturnnocharge: "Return cancelled (no charge)",
  disposed: "Return disposed",
};

/** Status order: a later stage is never replaced by an earlier one. */
export function statusRank(status: string | null | undefined): number {
  if (!status) return 0;
  if (status === "Pending") return 1;
  if (status === "Ready to Ship") return 2;
  if (status === "Shipped" || status === "Cancelled") return 3;
  if (status === "Return in transit") return 4;
  if (status.startsWith("Return")) return 5;
  if (status.startsWith("Claim")) return 6;
  return 1;
}

/**
 * Parses response text without losing digits: Meesho ids such as
 * 357119381779228288 are longer than a JS number can hold exactly.
 */
export function parseJsonSafe(text: string): unknown {
  const quoted = text.replace(/([:\[,]\s*)(-?\d{16,})(?=\s*[,\]}])/g, '$1"$2"');
  try {
    return JSON.parse(quoted);
  } catch {
    return null;
  }
}

type Scalar = string | number | boolean;
type Fields = Map<string, Scalar>;

const norm = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, "");

const KEYS = {
  subOrder: ["subordernum", "subordernumber", "suborderid", "suborderno", "subordercode", "suborder"],
  sku: ["suppliersku", "supplierskuid", "skuid", "sku", "productsku", "skucode", "sellersku"],
  product: ["productname", "producttitle", "catalogname", "productdisplayname", "name"],
  image: ["image", "imageurl", "imageurls"],
  size: ["variation", "variationname", "size", "sizename", "productsize", "variant"],
  qty: ["quantity", "qty", "orderquantity", "itemquantity"],
  price: [
    "meeshoprice",
    "supplierprice",
    "supplierlistedprice",
    "transferprice",
    "sellingprice",
    "productprice",
    "itemprice",
    "price",
  ],
  dispatch: [
    "dispatchdate",
    "dispatchby",
    "dispatchbydate",
    "expecteddispatchdateiso", // Meesho orders list
    "expecteddispatchdate",
    "slabreachdate",
    "sladate",
    "shipbydate",
    "sladuedate",
  ],
  orderDate: ["creatediso", "orderdate", "ordercreatedat", "orderedat", "orderplacedat", "createddate", "createdat", "createdon"],
  courier: [
    "couriername",
    "courier",
    "courierpartner",
    "shippingpartner",
    "logisticspartner",
    "carriername",
    "carrier",
    "transportername",
  ],
  awb: ["awbnumber", "awbno", "awb", "trackingid", "trackingnumber"],
  status: ["suborderstatus", "orderstatus", "status", "claimstatus", "ticketstatus", "returnstatus"],
  returnType: ["returntype", "returncategory", "returnsubtype"],
  returnReason: ["returnreason", "reason", "returnreasonname"],
  returnFee: ["returnshippingfee", "returnshippingcharge", "returnfee", "returncharge", "reverseshippingcharge"],
  deliveryStatus: ["deliverystatus", "returndeliverystatus", "trackingstatus", "shipmentstatus"],
  ticket: ["ticketid", "ticketno", "ticketnumber", "claimid", "claimticketid"],
  claimDate: ["claimcreateddate", "claimdate", "createddate", "createdat", "createdon", "creatediso"],
  claimAmount: ["claimamount", "approvedamount", "paidamount", "amountpaid", "settledamount", "settlementamount"],
};

function pick(fields: Fields, names: string[]): Scalar | undefined {
  for (const n of names) {
    const v = fields.get(n);
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return undefined;
}

const str = (v: Scalar | undefined): string | null =>
  v === undefined || typeof v === "boolean" ? null : String(v).trim() || null;

function num(v: Scalar | undefined): number | null {
  if (v === undefined || typeof v === "boolean") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[₹,\s]|Rs\.?/gi, ""));
  return Number.isFinite(n) ? n : null;
}

/** Scalar fields of an object, nested objects included, arrays left out. Shallow keys win. */
function flatten(obj: Record<string, unknown>, out: Fields = new Map(), depth = 0): Fields {
  const nested: Record<string, unknown>[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined) continue;
    // Meesho writes empty values as the text "None".
    if (typeof v === "string" && /^(none|null|undefined)$/i.test(v.trim())) continue;
    if (typeof v === "object") {
      // Returns and claims give a list of photos: the first one stands for the product.
      if (Array.isArray(v) && norm(k) === "imageurls" && typeof v[0] === "string" && !out.has("imageurls")) out.set("imageurls", v[0]);
      if (!Array.isArray(v) && depth < 3) nested.push(v as Record<string, unknown>);
      continue;
    }
    const key = norm(k);
    if (!out.has(key)) out.set(key, v as Scalar);
  }
  for (const n of nested) flatten(n, out, depth + 1);
  return out;
}

function hasSubOrder(obj: Record<string, unknown>): boolean {
  return Object.entries(obj).some(
    ([k, v]) => KEYS.subOrder.includes(norm(k)) && (typeof v === "string" || typeof v === "number") && String(v).length > 3,
  );
}

/**
 * Meesho's label flag can sit on the shipment group and on each sub-order. A label
 * is downloaded only when every flag says so, so one "not downloaded" wins.
 */
function keepNotDownloaded(merged: Fields, ...parts: Fields[]): void {
  const flags = parts.map((p) => p.get("labeldownloaded")).filter((v): v is boolean => typeof v === "boolean");
  if (flags.length) merged.set("labeldownloaded", flags.every(Boolean));
}

/** Collects order-line objects, each with the scalar fields of the objects around it. */
function collect(node: unknown, ctx: Fields, out: Fields[], depth = 0): void {
  if (depth > 12 || node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) collect(item, ctx, out, depth + 1);
    return;
  }
  const obj = node as Record<string, unknown>;
  const own = flatten(obj);
  const merged: Fields = new Map([...ctx, ...own]);
  keepNotDownloaded(merged, ctx, own);
  if (hasSubOrder(obj)) out.push(merged);
  for (const v of Object.values(obj)) {
    if (v && typeof v === "object") collect(v, merged, out, depth + 1);
  }
}

/** A line of the orders tabs that sends out a replacement, not the sale itself. */
const isExchange = (f: Fields): boolean => str(f.get("shipmenttype"))?.toLowerCase() === "exchange";

/** Order lines inside an order line (sub-orders of an order) are returned, the parent is not. */
function dedupeById(lines: Fields[]): Fields[] {
  const byId = new Map<string, Fields>();
  for (const f of lines) {
    const subOrder = str(pick(f, KEYS.subOrder));
    if (!subOrder) continue;
    // An exchange has the sub-order number of the original sale: never mix the two.
    const id = isExchange(f) ? `${subOrder} ${str(pick(f, ["id"])) ?? "exchange"}` : subOrder;
    const prev = byId.get(id) ?? new Map<string, Scalar>();
    const merged: Fields = new Map([...prev, ...f]);
    keepNotDownloaded(merged, prev, f);
    byId.set(id, merged);
  }
  return [...byId.values()];
}

function anyText(fields: Fields, re: RegExp): boolean {
  for (const v of fields.values()) if (typeof v === "string" && re.test(v)) return true;
  return false;
}

function adFlag(fields: Fields): boolean {
  for (const [k, v] of fields) {
    if (/^(isad|adorder|isadorder|isboosted|boosted|adsorder)$/.test(k) && (v === true || v === 1 || v === "true")) {
      return true;
    }
  }
  return anyText(fields, /^ad order$/i);
}

export interface Extracted {
  patches: OrderPatch[];
  prices: PricePatch[];
}

const AMAZON = /^https:\/\/sellercentral\.amazon\.in\//;
const FLIPKART = /^https:\/\/seller\.flipkart\.com\//;

export function extract(body: unknown, pageUrl: string): Extracted {
  if (pageUrl.startsWith(AMAZON_ADS)) return { patches: [], prices: [] }; // ad figures, no orders
  if (AMAZON.test(pageUrl)) return { patches: extractAmazon(body), prices: [] };
  if (FLIPKART.test(pageUrl)) return { patches: extractFlipkart(body), prices: [] };
  const page = pageKindFromUrl(pageUrl);
  if (page.kind === "ticket" || page.kind === "payments") return { patches: [], prices: [] };
  const lines: Fields[] = [];
  collect(body, new Map(), lines);
  const patches = dedupeById(lines).map((f) => toPatch(f, page));
  const prices = page.kind === "inventory" ? extractPrices(body) : [];
  return { patches, prices };
}

// Meesho's own delivery service goes by Valmo on labels.
const MEESHO_COURIERS: Record<string, string> = { MEESHO_LOGISTICS: "Valmo", XPRESS_BEES: "Xpressbees" };

/** Meesho names the delivery partner only inside grouping_key: <AWB>_XPRESS_BEES, sometimes with numbers after. */
function meeshoCourier(f: Fields): string | null {
  const awb = str(pick(f, KEYS.awb));
  const key = str(pick(f, ["groupingkey"]));
  if (!awb || !key?.startsWith(`${awb}_`)) return null;
  const code = key.slice(awb.length + 1).replace(/(_\d+)+$/, "").toUpperCase();
  if (!/^[A-Z]+(_[A-Z]+)*$/.test(code)) return null;
  return MEESHO_COURIERS[code] ?? code.split("_").map((w) => w[0] + w.slice(1).toLowerCase()).join(" ");
}

/** Meesho writes some replies as HTML. */
function plainText(value: string | null): string | null {
  if (!value) return null;
  const text = value
    .replace(/<br\s*\/?>|<\/(p|div|li)>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  return text.slice(0, 700) || null;
}

/**
 * An exchange of an order already sold. It says nothing about the sale's own date, size or
 * status (a cancelled exchange leaves the sale standing); only its label codes are kept
 * on the order, so scanning the parcel still finds it.
 */
function exchangePatch(f: Fields, status: string | null): OrderPatch {
  const subOrderId = str(pick(f, KEYS.subOrder))!;
  const id = str(pick(f, ["id"]));
  return {
    subOrderId,
    knownOnly: true,
    shipmentCode: str(pick(f, KEYS.awb)),
    packetId: str(pick(f, ["packetid"])),
    ...(id && {
      exchange: { id, date: normalizeDate(pick(f, KEYS.orderDate)), qty: num(pick(f, KEYS.qty)) ?? 1, cancelled: status === "Cancelled" },
    }),
  };
}

function toPatch(f: Fields, page: PageKind): OrderPatch {
  if (page.kind === "orders" && isExchange(f)) return exchangePatch(f, page.status);
  const patch: OrderPatch = {
    subOrderId: str(pick(f, KEYS.subOrder))!,
    sku: str(pick(f, KEYS.sku)),
    product: str(pick(f, KEYS.product)),
    size: str(pick(f, KEYS.size)),
    qty: num(pick(f, KEYS.qty)),
    price: num(pick(f, KEYS.price)),
    // On claims and returns, "created" dates belong to the ticket or the return, not the order.
    orderDate: page.kind === "orders" || page.kind === "other" ? normalizeDate(pick(f, KEYS.orderDate)) : null,
    dispatchDate: normalizeDate(pick(f, KEYS.dispatch)),
    courier: str(pick(f, KEYS.courier)) ?? meeshoCourier(f),
    awb: str(pick(f, KEYS.awb)),
    adOrder: adFlag(f),
    labelDownloaded: typeof f.get("labeldownloaded") === "boolean" ? (f.get("labeldownloaded") as boolean) : null,
    packetId: str(pick(f, ["packetid"])),
    breaching: anyText(f, /breach/i),
  };
  const image = imageUrl(pick(f, KEYS.image));
  if (image) patch.image = image;
  const time = patch.orderDate ? normalizeTime(pick(f, KEYS.orderDate)) : null;
  if (time) patch.orderTime = time;
  const rawStatus = str(pick(f, KEYS.status));

  if (page.kind === "orders") {
    patch.status = page.status ?? (rawStatus ? statusFromText(rawStatus) : null);
  } else if (page.kind === "returns") {
    const fee = num(pick(f, KEYS.returnFee));
    const reason = str(pick(f, KEYS.returnReason));
    const type = str(pick(f, KEYS.returnType));
    const isCourierReturn = /rto|courier/i.test(type ?? "") || (!reason || /^n\/?a$/i.test(reason)) && !fee;
    const shipment = str(pick(f, KEYS.deliveryStatus));
    // A tab this list doesn't know still says when the parcel reached the seller.
    patch.status = RETURN_STATUS[page.tab] ?? (/^delivered$/i.test(shipment ?? "") ? "Returned" : "Return in transit");
    const raised = normalizeDate(pick(f, ["createddateiso", "createddate"]));
    if (raised) patch.returnDate = raised;
    if (patch.status === "Returned") {
      const received = normalizeDate(pick(f, ["delivereddateiso", "delivereddate"]));
      if (received) patch.returnReceived = received;
    }
    const expected = normalizeDate(pick(f, ["expecteddeliverydateiso", "expecteddeliverydate"]));
    if (expected) patch.returnExpected = expected;
    patch.returnType = isCourierReturn
      ? "Courier return (RTO)"
      : `Customer return${reason ? ` (${reason})` : ""}`;
    if (fee !== null) {
      if (isCourierReturn) patch.courierReturnCharge = fee;
      else patch.customerReturnCharge = fee;
    }
    patch.deliveryStatus = shipment ?? (patch.status === "Returned" ? "Delivered" : "In transit");
  } else if (page.kind === "claims") {
    const word = (rawStatus ?? "").toLowerCase();
    const label = /approv|accept|resolved|paid|settled/.test(word)
      ? "Approved"
      : /reject|declin|closed/.test(word)
        ? "Rejected"
        : "Open";
    const ticket = str(pick(f, KEYS.ticket));
    const amount = num(pick(f, KEYS.claimAmount));
    patch.status = `Claim ${label.toLowerCase()}`;
    const canReopen = pick(f, ["reopenvalid"]);
    patch.claim = {
      ticket,
      status: label,
      issue: str(pick(f, ["issue"])),
      reply: plainText(str(pick(f, ["lastupdate"]))),
      reopenTill: normalizeDate(pick(f, ["reopenvalidity"])),
      canReopen: canReopen === true || String(canReopen).toLowerCase() === "true",
      updated: str(pick(f, ["modifiedat"])) ?? "",
    };
    patch.claimRaised = "Yes";
    patch.claimDate = normalizeDate(pick(f, KEYS.claimDate));
    patch.claimStatus = [
      `${label}${ticket ? ` (ticket ${ticket})` : ""}`,
      amount !== null && label === "Approved" ? `Rs ${amount} paid` : null,
    ]
      .filter(Boolean)
      .join("; ");
  } else if (rawStatus) {
    patch.status = statusFromText(rawStatus);
  }
  return patch;
}

function extractPrices(body: unknown): PricePatch[] {
  const out: PricePatch[] = [];
  const walk = (node: unknown, ctx: Fields, depth: number) => {
    if (depth > 12 || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach((n) => walk(n, ctx, depth + 1));
      return;
    }
    const own = flatten(node as Record<string, unknown>);
    const merged: Fields = new Map([...ctx, ...own]);
    const price = num(pick(own, ["meeshoprice", "supplierprice", "sellingprice", "price"]));
    if (price !== null && price > 0) {
      // Orders show the seller's SKU when there is one, else Meesho's style id
      // (e.g. 3ylgo-…), so keep the price under both.
      const ids = new Set(
        [str(pick(merged, KEYS.sku)), str(pick(merged, ["styleid", "productstyleid"]))].filter(
          (x): x is string => Boolean(x),
        ),
      );
      const size = str(pick(own, KEYS.size)) ?? "";
      for (const sku of ids) out.push({ sku, size, price });
    }
    for (const v of Object.values(node as Record<string, unknown>)) {
      if (v && typeof v === "object") walk(v, merged, depth + 1);
    }
  };
  walk(body, new Map(), 0);
  return out;
}
