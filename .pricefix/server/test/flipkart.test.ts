import { describe, expect, it } from "vitest";
import { extract } from "../src/extract.js";

const URL = "https://seller.flipkart.com/index.html#dashboard/active-orders";
const shipment = (n: number, extra: object, history: object = {}) => ({
  orderId: `OD00000000000000000${n}`, creationTime: "2026-11-29T23:38:26", dispatchByDate: "2026-12-01T12:00:00", sellerPrice: 522,
  statusHistory: history, shipmentOrderItems: [{ status: "approved" }],
  shipmentContents: { shipmentGroupSpecs: [{ quantity: 1, listing: { product: { sku: "S", title: "Saree" } } }] }, ...extra,
});
const read = (...shipments: object[]) =>
  extract({ data: { filteredShipmentGroups: { shipmentGroups: [{ shipments }] } } }, URL).patches;

describe("Flipkart", () => {
  it("reads an order that is still to be accepted", () => {
    expect(read(shipment(1, {}))).toEqual([expect.objectContaining({
      platform: "Flipkart", subOrderId: "OD000000000000000001", sku: "S", product: "Saree", qty: 1, price: 522,
      orderDate: "29-Nov-2026", dispatchDate: "01-Dec-2026", status: "Pending",
    })]);
  });

  it("counts only unaccepted orders as pending", () => {
    const statuses = read(
      shipment(1, {}, { reservationTime: "x", gettingAcceptedTime: "x" }),
      shipment(2, {}, { acceptedTime: "x" }),
      shipment(3, {}, { acceptedTime: "x", readyToDispatchTime: "x" }),
    ).map((p) => p.status);
    expect(statuses).toEqual(["Pending", "Ready to Ship", "Ready to Ship"]);
  });

  it("follows the shipment's history", () => {
    const out = read(
      shipment(1, {}, { readyToDispatchTime: "x" }),
      shipment(2, {}, { dispatchTime: "x" }),
      shipment(3, { completedStatus: "Delivered" }),
      shipment(4, { completedStatus: "Returned" }, { returnCreatedTime: "x" }),
      shipment(5, { completedStatus: "Returned" }, { returnCompletedTime: "x" }),
      shipment(6, { completedStatus: "Cancelled", sellerPrice: 0 }),
    );
    expect(out.map((p) => [p.status, p.deliveryStatus])).toEqual([
      ["Ready to Ship", null], ["Shipped", null], ["Shipped", "Delivered"], ["Return in transit", null], ["Returned", null], ["Cancelled", null],
    ]);
    expect(out[5]!.price).toBeNull();
  });

  it("reads the cancelled orders list", () => {
    const body = { items: [{ orderItems: [{ orderId: "OD000000000000000007", status: "cancelled", sku: "S", title: "Saree",
      quantity: 2, totalPrice: 400, orderDate: "2026-11-29T11:37:19.289+05:30" }] }] };
    expect(extract(body, URL).patches[0]).toMatchObject({ status: "Cancelled", qty: 2, price: 800, orderDate: "29-Nov-2026" });
  });
});
