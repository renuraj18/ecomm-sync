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
  orderDate?: string | null;
  /** HH:MM, India; kept apart from the order (order_times). */
  orderTime?: string | null;
  dispatchDate?: string | null;
  status?: string | null;
  courier?: string | null;
  awb?: string | null;
  adOrder?: boolean;
  breaching?: boolean;
  deliveryStatus?: string | null;
  returnType?: string | null;
  courierReturnCharge?: number | null;
  customerReturnCharge?: number | null;
  claimRaised?: string | null;
  claimStatus?: string | null;
  claimDate?: string | null;
  /** Product photo link; kept apart from the order (order_images). */
  image?: string | null;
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
