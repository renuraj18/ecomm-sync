import { describe, expect, it } from "vitest";
import { extractFlipkart } from "../src/flipkart.js";

describe("Flipkart shipment code", () => {
  it("keeps the shipment's internal id with its order", () => {
    const body = {
      data: {
        filteredShipmentGroups: {
          shipmentGroups: [{
            shipments: [{ orderId: "OD439348121419244100", internalId: "G-7412828292421638", status: "Pending", tracking: { trackingId: "FMPP4514474618" } }],
          }],
        },
      },
    };
    const [patch] = extractFlipkart(body);
    expect(patch?.subOrderId).toBe("OD439348121419244100");
    expect(patch?.shipmentCode).toBe("G-7412828292421638");
  });
});
