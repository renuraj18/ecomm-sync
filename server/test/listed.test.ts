import { describe, expect, it } from "vitest";
import { listedOrders } from "../src/listed.js";

const SYNC = "https://seller.flipkart.com/index.html#dashboard/my-orders";
const shipment = (orderId: string, history: Record<string, string>) => ({ orderId, statusHistory: history, shipmentOrderItems: [{ orderId }] });
const body = (hasMore: boolean, ...shipments: unknown[]) => ({
  data: { filteredShipmentGroups: { pageInfo: { hasMore }, shipmentGroups: [{ shipments }] } },
});

describe("Flipkart order lists", () => {
  it("names the open orders, and whether a sync read the whole list", () => {
    const list = body(false, shipment("OD111111111111", { acceptedTime: "x" }), shipment("OD222222222222", { shippedTime: "x" }));
    expect(listedOrders(list, SYNC)).toEqual({ open: ["OD111111111111"], wholeList: true });
    expect(listedOrders(body(false), SYNC)).toEqual({ open: [], wholeList: true });
  });

  it("does not take part of a list, or a page someone opened, as a whole read", () => {
    expect(listedOrders(body(true), SYNC)?.wholeList).toBe(false);
    expect(listedOrders(body(false), "https://seller.flipkart.com/index.html#dashboard/active-orders")?.wholeList).toBe(false);
  });

  it("ignores other responses", () => {
    expect(listedOrders({ items: [] }, SYNC)).toBeNull();
    expect(listedOrders(body(false), "https://supplier.meesho.com/")).toBeNull();
  });
});
