import { describe, expect, it } from "vitest";
import { normalizeDate } from "../src/dates.js";
import { extract, pageKindFromUrl, parseJsonSafe } from "../src/extract.js";

const PANEL = "https://supplier.meesho.com/panel/v3/new/fulfillment/abc123";

describe("parseJsonSafe", () => {
  it("keeps long ids exact", () => {
    const v = parseJsonSafe('{"sub_order_num": 357119381779228288, "qty": 1}') as Record<string, unknown>;
    expect(v.sub_order_num).toBe("357119381779228288");
    expect(v.qty).toBe(1);
  });
  it("returns null for non-JSON", () => {
    expect(parseJsonSafe("<html>")).toBeNull();
  });
});

describe("pageKindFromUrl", () => {
  it("reads order tabs", () => {
    expect(pageKindFromUrl(`${PANEL}/orders/pending`)).toEqual({ kind: "orders", status: "Pending" });
    expect(pageKindFromUrl(`${PANEL}/orders/ready-to-ship`)).toEqual({ kind: "orders", status: "Ready to Ship" });
    expect(pageKindFromUrl(`${PANEL}/orders/shipped`)).toEqual({ kind: "orders", status: "Shipped" });
    expect(pageKindFromUrl(`${PANEL}/orders/cancelled`)).toEqual({ kind: "orders", status: "Cancelled" });
  });
  it("reads returns and claims", () => {
    expect(pageKindFromUrl(`${PANEL}/returns/returnTracking-in-transit`)).toEqual({ kind: "returns", tab: "in-transit" });
    expect(pageKindFromUrl(`${PANEL}/claims`)).toEqual({ kind: "claims" });
    expect(pageKindFromUrl("https://supplier.meesho.com/panel/v3/new/services/abc/inventory/search")).toEqual({
      kind: "inventory",
    });
  });
});

describe("normalizeDate", () => {
  it("handles the common shapes", () => {
    expect(normalizeDate("27-Nov-2026")).toBe("27-Nov-2026");
    expect(normalizeDate("27 Nov 2026")).toBe("27-Nov-2026");
    expect(normalizeDate("2026-11-27")).toBe("27-Nov-2026");
    expect(normalizeDate("27/11/2026")).toBe("27-Nov-2026");
    // 26 Nov 2026 20:00 UTC is 27 Nov in India.
    expect(normalizeDate(Date.UTC(2026, 10, 26, 20, 0))).toBe("27-Nov-2026");
    expect(normalizeDate(Date.UTC(2026, 10, 26, 6, 0) / 1000)).toBe("26-Nov-2026");
    expect(normalizeDate("soon")).toBeNull();
  });
});

describe("extract", () => {
  it("reads a pending order list with nested product data", () => {
    const body = parseJsonSafe(`{
      "data": { "orders": [
        { "order_id": "O1", "order_date": "2026-11-26", "sub_orders": [
          { "sub_order_num": 357119381779228288, "quantity": 1, "sla_breach_date": "27-Nov-2026",
            "product": { "product_name": "Men's Traditional Mundu Shirt Combo", "supplier_sku": "VS-FS-23-MGOLD",
                         "variation": "XL", "meesho_price": 700 },
            "tags": ["Ad order"] }
        ]}
      ]}
    }`);
    const { patches } = extract(body, `${PANEL}/orders/pending`);
    expect(patches).toHaveLength(1);
    expect(patches[0]).toMatchObject({
      subOrderId: "357119381779228288",
      sku: "VS-FS-23-MGOLD",
      product: "Men's Traditional Mundu Shirt Combo",
      size: "XL",
      qty: 1,
      price: 700,
      orderDate: "26-Nov-2026",
      dispatchDate: "27-Nov-2026",
      status: "Pending",
    });
  });

  it("reads courier, AWB and the ad flag on shipped orders", () => {
    const body = {
      list: [
        {
          suborder_id: "356848604089656978_1",
          sku: "VS-HS2-05-PEACOCK",
          name: "Traditional Vesti Shirt Set",
          courier_name: "Valmo",
          awb_number: "VL123",
          is_ad_order: true,
        },
      ],
    };
    const { patches } = extract(body, `${PANEL}/orders/shipped`);
    expect(patches[0]).toMatchObject({ status: "Shipped", courier: "Valmo", awb: "VL123", adOrder: true });
  });

  it("marks breaching orders", () => {
    const body = { rows: [{ sub_order_num: "357217363061089932_1", sla_status: "Breaching Soon" }] };
    expect(extract(body, `${PANEL}/orders/pending`).patches[0]!.breaching).toBe(true);
  });

  it("tells courier returns from customer returns", () => {
    const body = {
      data: [
        { sub_order_num: "A1_1", return_reason: "N/A", return_shipping_fee: 0 },
        { sub_order_num: "B2_1", return_reason: "Defective product", return_shipping_fee: 175 },
      ],
    };
    const { patches } = extract(body, `${PANEL}/returns/returnTracking-delivered`);
    expect(patches[0]).toMatchObject({ status: "Returned", returnType: "Courier return (RTO)", courierReturnCharge: 0 });
    expect(patches[1]).toMatchObject({
      status: "Returned",
      returnType: "Customer return (Defective product)",
      customerReturnCharge: 175,
      deliveryStatus: "Delivered",
    });
  });

  it("reads claims", () => {
    const body = { tickets: [{ sub_order_id: "C3_1", ticket_id: "7938", status: "APPROVED", approved_amount: 860.4 }] };
    expect(extract(body, `${PANEL}/claims`).patches[0]).toMatchObject({
      status: "Claim approved",
      claimRaised: "Yes",
      claimStatus: "Approved (ticket 7938); Rs 860.4 paid",
    });
  });

  it("reads prices on inventory pages", () => {
    const body = { catalogs: [{ supplier_sku: "KOLAM-PINK", variations: [{ variation: "Free Size", meesho_price: 799 }] }] };
    const { prices, patches } = extract(body, "https://supplier.meesho.com/panel/v3/new/services/x/inventory/search");
    expect(patches).toHaveLength(0);
    expect(prices).toContainEqual({ sku: "KOLAM-PINK", size: "Free Size", price: 799 });
  });

  it("ignores responses without orders", () => {
    expect(extract({ user: { id: 1, name: "x" } }, `${PANEL}/orders/pending`).patches).toHaveLength(0);
  });
});
