import { describe, expect, it } from "vitest";
import { amazonStatus } from "../src/amazon.js";
import { extract } from "../src/extract.js";
import { emptyOrder, mergeOrder } from "../src/merge.js";

const AZ = "https://sellercentral.amazon.in";
const epoch = (iso: string) => Date.parse(iso) / 1000;

describe("Amazon", () => {
  it("maps the order statuses", () => {
    expect(["Unshipped", "WaitingForPickUp", "Canceled", "Shipped", "PickedUp", "Pending", "Odd"].map(amazonStatus)).toEqual(
      ["Pending", "Ready to Ship", "Cancelled", "Shipped", "Shipped", "Pending", null],
    );
  });

  it("reads Easy Ship orders, adding up several items", () => {
    const body = {
      orders: [{
        amazonOrderId: "405-0000000-0000001", orderFulfillmentStatus: "Unshipped",
        orderDate: epoch("2026-11-29T20:00:00Z") + 0.785, latestShipDate: epoch("2026-12-01T18:00:00Z"),
        orderItems: [
          { sellerSku: "A", productName: "Saree A", quantityOrdered: 2, unitPrice: { Amount: 100 } },
          { sellerSku: "B", productName: "Saree B", quantityOrdered: 1, unitPrice: { Amount: 50 } },
        ],
      }],
    };
    const { patches } = extract(body, `${AZ}/orders-v3/mfn/unshipped/easyship?page=1`);
    expect(patches).toEqual([expect.objectContaining({
      platform: "Amazon", subOrderId: "405-0000000-0000001", sku: "A, B", qty: 3, price: 250,
      orderDate: "30-Nov-2026", dispatchDate: "01-Dec-2026", status: "Pending",
    })]);
  });

  it("keeps the quantity of a cancelled order", () => {
    const body = { orders: [{ amazonOrderId: "405-0000000-0000002", orderFulfillmentStatus: "Canceled",
      orderItems: [{ sellerSku: "A", quantityOrdered: 0, quantityCanceled: 1, unitPrice: { Amount: 950 } }] }] };
    expect(extract(body, `${AZ}/x`).patches[0]).toMatchObject({ qty: 1, price: 950, status: "Cancelled" });
  });

  it("reads returns and moves the order forward to them", () => {
    const body = { returnRequests: [{
      orderInfo: { orderId: { value: "405-0000000-0000003" } }, requestState: { value: "PendingRefund" }, closeDate: null,
      items: [{ merchantSKU: { value: "A" }, product: { value: "Saree" }, returnQuantity: 1, returnReason: { value: "AMZ-PG-APP-STYLE" } }],
      labelInfo: { carrierName: "ATS", carrierTrackingId: { value: "T1" } },
    }] };
    const patch = extract(body, `${AZ}/manage/returns/mfn`).patches[0]!;
    expect(patch).toMatchObject({ status: "Return requested", deliveryStatus: "Pending Refund", returnType: "Customer return (AMZ-PG-APP-STYLE)" });
    const shipped = mergeOrder(emptyOrder("F", patch.subOrderId), { subOrderId: patch.subOrderId, platform: "Amazon", status: "Shipped" }).row;
    const { row } = mergeOrder(shipped, patch);
    expect([row.platform, row.status]).toEqual(["Amazon", "Return requested"]);
  });

  it("reads the day a closed return came back", () => {
    const body = { returnRequests: [{
      orderInfo: { orderId: { value: "405-0000000-0000004" } }, requestState: { value: "Completed" }, closeDate: Date.UTC(2026, 11, 11, 6),
      items: [{ merchantSKU: { value: "A" }, returnQuantity: 1 }],
    }] };
    expect(extract(body, `${AZ}/manage/returns/mfn`).patches[0]).toMatchObject({ status: "Returned", returnReceived: "11-Dec-2026" });
  });

  it("takes a return's order total as its price only when the order has none", () => {
    const body = { returnRequests: [{
      orderInfo: { orderId: { value: "408-3587999-4939513" }, totalOrderValue: { currencyValue: "1999.0", currencyCode: "INR" } },
      requestState: { value: "PendingRefund" }, items: [{ merchantSKU: { value: "COMBO-1" }, returnQuantity: 1 }],
    }] };
    const patch = extract(body, `${AZ}/returns/api/return-requests`).patches[0]!;
    expect(patch.priceFallback).toBe(1999);
    expect(mergeOrder(emptyOrder("F", patch.subOrderId), patch).row.price).toBe(1999);
    const priced = { ...emptyOrder("F", patch.subOrderId), price: 1899 };
    expect(mergeOrder(priced, patch).row.price).toBe(1899);
  });

  describe("items on a return", () => {
    const id = "405-0000000-0000005";
    const request = (sku: string, orderItemId: string) => ({
      orderInfo: { orderId: { value: id }, totalOrderValue: { currencyValue: "1900.0" } }, requestState: { value: "Completed" },
      closeDate: Date.UTC(2026, 11, 11, 6), items: [{ orderItemId, merchantSKU: { value: sku }, product: { value: `Saree ${sku}` }, returnQuantity: 1 }],
    });
    const read = (...returnRequests: unknown[]) => extract({ returnRequests }, `${AZ}/returns/api/return-requests`).patches;
    const apply = (row: ReturnType<typeof emptyOrder>, patches: ReturnType<typeof read>) => patches.reduce((r, p) => mergeOrder(r, p).row, row);

    it("keeps the ordered quantity when one of two pieces comes back", () => {
      const ordered = { ...emptyOrder("F", id), sku: "A", product: "Saree A", qty: 2, price: 1900 };
      expect(apply(ordered, read(request("A", "1")))).toMatchObject({ sku: "A", qty: 2, price: 1900, status: "Returned" });
    });

    it("keeps both SKUs when each comes back as its own request", () => {
      const ordered = { ...emptyOrder("F", id), sku: "A, B", product: "Saree A, Saree B", qty: 2, price: 1900 };
      expect(apply(ordered, read(request("B", "2"), request("A", "1")))).toMatchObject({ sku: "A, B", product: "Saree A, Saree B", qty: 2 });
    });

    it("fills an order never seen on the order lists from all its requests, each item once", () => {
      expect(apply(emptyOrder("F", id), read(request("A", "1"), request("B", "2"), request("A", "1")))).toMatchObject({ sku: "A, B", qty: 2, price: 1900 });
    });

    it("lets the order list correct what a return filled in", () => {
      const filled = apply(emptyOrder("F", id), read(request("A", "1")));
      const order = { orders: [{ amazonOrderId: id, orderItems: [{ sellerSku: "A", quantityOrdered: 2, unitPrice: { Amount: 950 } }] }] };
      expect(apply(filled, extract(order, `${AZ}/x`).patches)).toMatchObject({ qty: 2, price: 1900 });
    });
  });

  it("ignores Amazon responses that are not orders", () => {
    expect(extract({ navigation: [{ orders: "x" }] }, `${AZ}/home`).patches).toEqual([]);
    expect(extract({ orders: [{ sku: "x" }] }, `${AZ}/x`).patches).toEqual([]);
  });
});
