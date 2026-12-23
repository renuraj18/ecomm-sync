import { describe, expect, it } from "vitest";
import { extract } from "../src/extract.js";
import { emptyOrder, mergeOrder } from "../src/merge.js";
import { buildProfit } from "../src/profit.js";
import { DEFAULT_PROFIT_RATES } from "../src/config.js";

const FK = "https://seller.flipkart.com/index.html#dashboard/payments/spf";
const spf = (o: object = {}) => ({
  return_type: "customer_return", total_price: 900, reason_code_display: "Wrong product returned", approved_amount: 600.5, claim_id: "C1", sku: " S1", product_details: "Saree",
  status: "APPROVED", order_id: "OD000000000000000001", created_at: "2026-12-08 13:41:14.0", updated_at: "2026-12-10 02:17:05.0", seller_requested_quantity: 1, ...o,
});
const read = (...claims: object[]) => extract({ data: { getSpfClaims: { has_more: false, claims } } }, FK).patches;

describe("Flipkart claims", () => {
  it("reads an approved claim with its money and the day it was decided", () => {
    expect(read(spf())[0]).toMatchObject({
      platform: "Flipkart", subOrderId: "OD000000000000000001", status: "Claim approved", claimRaised: "Yes", claimDate: "08-Dec-2026",
      claimStatus: "Approved (claim C1); Rs 600.5 approved",
      claim: { ticket: "C1", status: "Approved", issue: "Wrong product returned", amount: 600.5, decided: "10-Dec-2026" },
    });
  });

  it("ignores the amount Flipkart shows on claims it did not approve", () => {
    const out = read(spf({ status: "REJECTED" }), spf({ status: "NOT_APPROVED" }), spf({ status: "SELLER_PENDING" }), spf({ status: "PROCESSING" }));
    expect(out.map((p) => [p.claim!.status, p.claim!.amount, p.claim!.decided])).toEqual([
      ["Rejected", null, "10-Dec-2026"], ["Rejected", null, "10-Dec-2026"], ["Open", null, null], ["Open", null, null],
    ]);
  });

  it("keeps the items an order already has, and fills those of an unknown one", () => {
    const known = { ...emptyOrder("One", "OD000000000000000001"), sku: "S1, S2", qty: 2, price: 1800, status: "Shipped", statusRank: 3 };
    expect(mergeOrder(known, read(spf())[0]!).row).toMatchObject({ sku: "S1, S2", qty: 2, price: 1800, status: "Claim approved", returnType: "Customer return" });
    expect(mergeOrder(emptyOrder("One", "OD000000000000000001"), read(spf())[0]!).row).toMatchObject({ platform: "Flipkart", sku: "S1", qty: 1, price: 900 });
  });

  it("counts on the day it was decided", () => {
    const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
    const claim = { firm: "One", platform: "Flipkart", master: "A", order: "Claim approved", status: "Approved", raised: "28-Nov-2026", reply: null, qty: 1, value: 900, amount: 600.5, decided: "10-Dec-2026" };
    const r = buildProfit({ from: day("2026-12-01"), to: day("2026-12-31"), today: day("2026-12-31"), rows: [], masters: new Map([["A", { name: "SAREE", combo: false, cost: 200 }]]), ads: new Map(), rates: DEFAULT_PROFIT_RATES,
      claims: [claim, { ...claim, status: "Rejected", amount: null }] });
    expect(r.cells[0]).toMatchObject({ platform: "Flipkart", claimsApproved: 1, claimsRejected: 1, claimPaid: 600.5, claimLost: 400 });
    expect(r.bars[9]).toMatchObject({ claimPaid: 600.5 });
  });
});

describe("Amazon claims", () => {
  const safet = (o: object = {}) => ({ orderId: "402-1111111-1111111", claimId: "1-2-3", status: "Granted", raised: "Sat, Dec 5, 2026, 04:25 pm", decided: "Sun, Dec 6, 2026", product: "Saree", qty: "1",
    reason: "Not received in original condition", asked: "₹1,353.15", paid: "₹1,353.15", ...o });
  const amazon = (...safetClaims: object[]) => extract({ safetClaims }, "https://sellercentral.amazon.in/safet-claims/").patches;

  it("reads granted, denied and waiting claims", () => {
    expect(amazon(safet())[0]).toMatchObject({ platform: "Amazon", status: "Claim approved", claimDate: "05-Dec-2026", claim: { status: "Approved", amount: 1353.15, decided: "06-Dec-2026" } });
    const out = amazon(safet({ status: "Denied" }), safet({ status: "Under Investigation", decided: null }), safet({ status: "Awaiting Seller Response", decided: null }));
    expect(out.map((p) => [p.claim!.status, p.claim!.amount, p.claim!.decided])).toEqual([["Rejected", null, "06-Dec-2026"], ["Open", null, null], ["Open", null, null]]);
  });

  it("reads an empty list as no claims", () => expect(amazon()).toEqual([]));
});
