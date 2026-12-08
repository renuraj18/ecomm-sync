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

  it("is downloaded only when every flag says so", () => {
    const body = { data: { subOrders: [{ sub_order_num: "222_1", label_downloaded: true }] } };
    expect(extract(body, PAGE).patches.find((p) => p.subOrderId === "222_1")?.labelDownloaded).toBe(true);
  });
});
