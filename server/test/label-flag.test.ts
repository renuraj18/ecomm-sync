import { describe, expect, it } from "vitest";
import { extract } from "../src/extract.js";

const PAGE = "https://supplier.meesho.com/panel/v3/new/fulfillment/store/orders/ready-to-ship";

describe("Meesho label downloaded flag", () => {
  it("is not downloaded when the group says so, even if a sub-order says downloaded", () => {
    const body = {
      total_count: 1,
      data: {
        groups: [{ label_downloaded: false, orders: [{ sub_orders: [{ sub_order_num: "111_1", label_downloaded: true }] }] }],
        subOrders: [{ sub_order_num: "111_1", label_downloaded: true }],
      },
    };
    const { patches } = extract(body, PAGE);
    expect(patches.find((p) => p.subOrderId === "111_1")?.labelDownloaded).toBe(false);
  });

  it("carries the group's packet id, which Meesho sets once the parcel is scanned as packed", () => {
    const body = { data: { groups: [
      { awb: "VL1", packet_id: "KP7CTNB17171855", label_downloaded: true, orders: [{ sub_orders: [{ sub_order_num: "333_1" }] }] },
      { awb: "VL2", label_downloaded: true, orders: [{ sub_orders: [{ sub_order_num: "444_1" }] }] },
    ] } };
    const { patches } = extract(body, PAGE);
    expect(patches.find((p) => p.subOrderId === "333_1")?.packetId).toBe("KP7CTNB17171855");
    expect(patches.find((p) => p.subOrderId === "444_1")?.packetId ?? null).toBeNull();
  });

  it("is downloaded only when every flag says so", () => {
    const body = { data: { subOrders: [{ sub_order_num: "222_1", label_downloaded: true }] } };
    expect(extract(body, PAGE).patches.find((p) => p.subOrderId === "222_1")?.labelDownloaded).toBe(true);
  });
});
