import type { ProfitRates } from "./config.js";
import { dayNumber } from "./today.js";

/**
 * What a marketplace keeps from one order that was shipped and not returned.
 * Fees include 18% GST. TCS and TDS are left out: they come back as tax credit.
 * Checked against settled orders of both firms on 23-Dec-2026.
 */

const GST = 1.18;

/** Amazon: up to this price a piece has no commission and a lower closing fee. */
const AMAZON_FREE_UP_TO = 1000;
const AMAZON_CLOSING = { low: 48, high: 79 };
/** Amazon's commission above that price, in %. A set with a shirt in it is charged as a shirt. */
const AMAZON_COMMISSION = { shirt: 21, saree: 15, other: 19 };

/** Flipkart: no commission on fashion, and a fixed fee since this day. */
const FLIPKART_FEE_SINCE = dayNumber("01-Dec-2026")!;
/** Orders up to 1,351 paid the low fee and from 1,718 the high one; where it changes is a guess. */
const FLIPKART_FIXED = { low: 15, high: 25, highFrom: 1500 };

export interface FeeOrder {
  platform: string;
  day: number;
  title: string | null;
  qty: number | null;
  /** Sale value of the whole order. */
  value: number | null;
  /** What the site itself says it pays for the order (Meesho); null or left out when not read. */
  paid?: number | null;
}

function amazonCommission(title: string | null) {
  if (/shirt/i.test(title ?? "")) return AMAZON_COMMISSION.shirt;
  return /sar(ee|i)\b/i.test(title ?? "") ? AMAZON_COMMISSION.saree : AMAZON_COMMISSION.other;
}

/** Taken from Meesho's payments as a tax credit: TCS 0.5% and TDS 0.1% of the price without its 5% GST. */
const MEESHO_TAX = 0.006 / 1.05;
/** Meesho's own charge has been ₹7 to ₹20 an order. More than this missing means a lower sale price. */
const MEESHO_CHARGE_UP_TO = 25;

/** `lower` is the part of `fees` that is really a lower sale price than the saved one (Meesho). */
export function orderFees(o: FeeOrder, rates: ProfitRates): { fees: number; lower: number } {
  const value = o.value ?? 0;
  if (o.platform === "Meesho" && o.paid) {
    const missing = value - o.paid * (1 + MEESHO_TAX);
    if (missing >= 0 && missing < MEESHO_CHARGE_UP_TO) return { fees: missing, lower: 0 };
    // Negative when it sold for more than the saved price.
    return { fees: missing, lower: missing - rates.meeshoFee };
  }
  if (o.platform === "Meesho") {
    const lower = value * rates.meeshoLower / 100;
    return { fees: rates.meeshoFee + lower, lower };
  }
  if (o.platform === "Flipkart") {
    const fixed = value >= FLIPKART_FIXED.highFrom ? FLIPKART_FIXED.high : FLIPKART_FIXED.low;
    return { fees: o.day < FLIPKART_FEE_SINCE ? 0 : fixed * GST, lower: 0 };
  }
  if (o.platform !== "Amazon") return { fees: 0, lower: 0 };
  const pieces = o.qty || 1;
  const fees = value / pieces <= AMAZON_FREE_UP_TO
    ? AMAZON_CLOSING.low * pieces
    : AMAZON_CLOSING.high * pieces + value * amazonCommission(o.title) / 100;
  return { fees: fees * GST + rates.amazonShipping, lower: 0 };
}
