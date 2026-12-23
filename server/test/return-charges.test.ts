import { describe, expect, it } from "vitest";
import { extract } from "../src/extract.js";
import { emptyOrder, mergeOrder } from "../src/merge.js";
import type { OrderPatch } from "../src/types.js";

const FK = "https://seller.flipkart.com/index.html#dashboard/x";
const AZ = "https://sellercentral.amazon.in/payments/dashboard/index.html";
const DAY = 86_400_000;
const T = Date.parse("2026-12-10T06:00:00Z");

describe("Flipkart returns", () => {
  const item = (n: number, data: object) => ({ order_id: { orderId: `OD00000000000000000${n}` }, data: { created_date: "2026-12-15T20:07:12.000Z", ...data } });
  const read = (...items: object[]) => extract({ data: { response: { count: items.length, return_item_list: items } } }, FK).patches;

  it("tells customer returns from courier returns", () => {
    const [customer, courier, coming] = read(
      item(1, { return_type: "customer_return", shipment_status: "delivered", completed_date: "2026-12-20T09:00:00.000Z", promise_date: "2027-01-06T18:29:59.000Z", tracking_id: "FMPR1", order_items: [{ sub_reason: "DIFFERENT_COLOR_RECEIVED" }] }),
      item(2, { return_type: "courier_return", shipment_status: "delivered", completed_date: "2026-12-17T09:00:00.000Z", tracking_id: "FMPC1" }),
      item(3, { return_type: "customer_return", shipment_status: "start" }),
    );
    expect(customer).toEqual({
      platform: "Flipkart", subOrderId: "OD000000000000000001", knownOnly: true, status: "Returned", returnType: "Customer return (Different color received)",
      returnDate: "16-Dec-2026", returnReceived: "20-Dec-2026", returnExpected: "06-Jan-2027", shipmentCode: "FMPR1",
    });
    expect(courier).toMatchObject({ status: "Returned", returnType: "Courier return (RTO)" });
    expect(courier!.shipmentCode).toBeUndefined();
    expect(coming).toMatchObject({ status: "Return in transit", returnType: "Customer return" });
  });

  it("takes the charge from what was settled on returned orders only", () => {
    const row = (n: number, status: string, kind: string, settled: number) => ({ orderId: `OD00000000000000000${n}`, status, kind, settled });
    const { patches } = extract({ orderSettlements: [
      row(1, "RETURNED", "Return", -150.25), row(2, "RETURNED", "Return", 0), row(3, "DELIVERED", "Sale", 500),
      row(4, "RETURN_REQUESTED", "Sale", 800), row(5, "RETURNED", "Return", -100.1), row(5, "RETURNED", "Return", -50),
    ] }, FK);
    expect(patches.map((p) => [p.subOrderId.slice(-1), p.returnCharge])).toEqual([["1", 150.25], ["2", 0], ["5", 150.1]]);
  });
});

describe("Amazon return charges", () => {
  const entry = (id: string, kind: string, goods: number, fees: number, day = 0) => ({ orderId: id, kind, goods, fees, at: T + day * DAY });
  const read = (rows: object[], from = T - 80 * DAY) => extract({ orderCharges: rows, from }, AZ).patches;
  const A = "402-1111111-1111111";

  it("adds up every fee kept on a customer's return", () => {
    expect(read([entry(A, "Order Payment", 1000, -50), entry(A, "Amazon Easy Ship Charges", 0, -60), entry(A, "Refund", -1000, -70, 6)]))
      .toEqual([{ platform: "Amazon", subOrderId: A, knownOnly: true, returnCharge: 180 }]);
  });

  it("finds orders that were never delivered", () => {
    expect(read([entry(A, "Order Payment", 900, -50), entry(A, "Service Fees", 0, -60), entry(A, "Refund", -900, 50, 5)])[0])
      .toMatchObject({ status: "Return in transit", returnTypeFallback: "Courier return (RTO)", returnDate: "15-Dec-2026", returnCharge: 60 });
  });

  it("takes off the shipping fee Amazon gives back on those", () => {
    expect(read([entry(A, "Order Payment", 900, -50), entry(A, "Service Fees", 0, -60), entry(A, "Refund", -900, 50, 5), entry(A, "Amazon Easy Ship Charges", 0, 60, 5)])[0])
      .toMatchObject({ returnTypeFallback: "Courier return (RTO)", returnCharge: 0 });
  });

  it("leaves out orders not refunded, and those whose earlier entries may be missing", () => {
    expect(read([entry(A, "Order Payment", 900, -56), entry(A, "Amazon Easy Ship Charges", 0, -60)])).toEqual([]);
    expect(read([entry(A, "Refund", -900, 56)])).toEqual([]);
    expect(read([entry(A, "Order Payment", 900, -56), entry(A, "Refund", -900, 56)], T - 2 * DAY)).toEqual([]);
  });
});

describe("saving a return charge", () => {
  const base = { ...emptyOrder("One", "X"), status: "Shipped", statusRank: 3 };
  const patch = (p: Partial<OrderPatch>): OrderPatch => ({ subOrderId: "X", ...p });

  it("goes by the order's own return type", () => {
    expect(mergeOrder({ ...base, returnType: "Customer return" }, patch({ returnCharge: 150 })).row).toMatchObject({ customerReturnCharge: 150, courierReturnCharge: null });
    expect(mergeOrder({ ...base, returnType: "Courier return (RTO)" }, patch({ returnCharge: 0 })).row).toMatchObject({ courierReturnCharge: 0, customerReturnCharge: null });
    expect(mergeOrder(base, patch({ returnCharge: 150 }))).toMatchObject({ changed: false });
  });

  it("marks an Amazon courier return, but never replaces a customer's return", () => {
    const rto = patch({ status: "Return in transit", returnTypeFallback: "Courier return (RTO)", returnCharge: 60 });
    expect(mergeOrder(base, rto).row).toMatchObject({ status: "Return in transit", returnType: "Courier return (RTO)", courierReturnCharge: 60 });
    expect(mergeOrder({ ...base, status: "Returned", statusRank: 5, returnType: "Customer return (X)" }, rto).row)
      .toMatchObject({ status: "Returned", returnType: "Customer return (X)", customerReturnCharge: 60 });
  });
});
