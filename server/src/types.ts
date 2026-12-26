export interface Env {
  DB: D1Database;
  /** Admin page password. */
  ADMIN_TOKEN: string;
  GOOGLE_SERVICE_ACCOUNT_JSON: string;
}

/** What one panel response says about one sub-order. Missing fields mean "not known here". */
export type Platform = "Meesho" | "Flipkart" | "Amazon";

export interface OrderPatch {
  subOrderId: string;
  /** Left out = Meesho. */
  platform?: Platform;
  sku?: string | null;
  product?: string | null;
  size?: string | null;
  qty?: number | null;
  price?: number | null;
  /** A price used only when the order has none yet (Amazon returns list: the order total). */
  priceFallback?: number | null;
  orderDate?: string | null;
  /** HH:MM, India; kept apart from the order (order_times). */
  orderTime?: string | null;
  dispatchDate?: string | null;
  status?: string | null;
  courier?: string | null;
  awb?: string | null;
  adOrder?: boolean;
  /** Meesho's label state on its Ready to Ship list: true when downloaded. Kept apart from orders (label_downloads). */
  labelDownloaded?: boolean | null;
  /** Meesho's packet id, set once the parcel is scanned as packed in Meesho's panel. Moves the order to Packed. */
  packetId?: string | null;
  breaching?: boolean;
  deliveryStatus?: string | null;
  returnType?: string | null;
  courierReturnCharge?: number | null;
  customerReturnCharge?: number | null;
  /** What a return cost, when the source doesn't say which kind it was: saved by the order's own return type. */
  returnCharge?: number | null;
  /** What was ordered, used only where the order doesn't say (a claim names one item of an order that can hold several). */
  itemFallback?: { sku: string | null; product: string | null; qty: number | null };
  /** A return type used only when the order has none yet. */
  returnTypeFallback?: string | null;
  /** Payment entries also cover orders from before the sync began: never add an order for one. */
  knownOnly?: boolean;
  claimRaised?: string | null;
  claimStatus?: string | null;
  claimDate?: string | null;
  /** The day the return was raised; kept apart from the order (order_returns). */
  returnDate?: string | null;
  /** Another code the seller site shows for the order (Flipkart's shipment id); scans may use it. */
  shipmentCode?: string | null;
  /** The day the returning parcel reached the seller (order_received). */
  returnReceived?: string | null;
  /** The day the returning parcel is expected back (order_expected). */
  returnExpected?: string | null;
  /** The claim's details; kept apart from the order (order_claims). */
  claim?: ClaimInfo;
  /** Set when the line is an exchange of the order, not the order itself; kept apart (order_exchanges). */
  exchange?: ExchangeInfo;
  /** Product photo link; kept apart from the order (order_images). */
  image?: string | null;
}

/** A piece sent out in exchange for the one the customer returns. */
export interface ExchangeInfo {
  id: string;
  date: string | null;
  qty: number;
  cancelled: boolean;
}

export interface ClaimInfo {
  ticket: string | null;
  status: "Open" | "Approved" | "Rejected";
  issue: string | null;
  /** The latest reply, as plain text. */
  reply: string | null;
  reopenTill: string | null;
  canReopen: boolean;
  updated: string;
  /** What an approved claim pays, and the day the site decided the claim, where the site gives them as figures. */
  amount?: number | null;
  decided?: string | null;
}

export interface PricePatch {
  sku: string;
  size: string;
  price: number;
}

/** An order as kept in D1. */
export interface OrderRow {
  platform: Platform;
  firm: string;
  subOrderId: string;
  sku: string | null;
  product: string | null;
  size: string | null;
  qty: number | null;
  price: number | null;
  orderDate: string | null;
  dispatchDate: string | null;
  status: string | null;
  statusRank: number;
  courier: string | null;
  awb: string | null;
  adOrder: boolean;
  breaching: boolean;
  deliveryStatus: string | null;
  returnType: string | null;
  courierReturnCharge: number | null;
  customerReturnCharge: number | null;
  claimRaised: string | null;
  claimStatus: string | null;
  claimDate: string | null;
  sheetNotes: string | null;
}
