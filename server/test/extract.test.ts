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
    // No time zone: late evening stays on the same day.
    expect(normalizeDate("2026-11-27T21:48:53.518")).toBe("27-Nov-2026");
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

  it("reads Meesho's delivery partner from the grouping key", () => {
    const group = (awb: string, key: string, n: number) => ({ awb, grouping_key: key, orders: [{ sub_orders: [{ sub_order_num: `36037803647754214${n}_1` }] }] });
    const body = {
      groups: [
        group("VL0086318989475", "VL0086318989475_MEESHO_LOGISTICS_1_1", 1),
        group("134096181914474", "134096181914474_XPRESS_BEES", 2),
        group("1490844499868301", "1490844499868301_DELHIVERY_1_1", 3),
      ],
    };
    expect(extract(body, `${PANEL}/orders/ready-to-ship`).patches.map((p) => p.courier)).toEqual(["Valmo", "Xpressbees", "Delhivery"]);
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

  it("reads Meesho's real return tabs (completed_delivered, intransit, completed_lost)", () => {
    const item = { sub_order_num: "D4_1", type: "RTO", shipment_status: "Delivered", delivered_date_iso: "2026-12-11T16:27:47+0530" };
    expect(extract({ data: [item] }, `${PANEL}/returns/returnTracking-completed_delivered`).patches[0]).toMatchObject({ status: "Returned", deliveryStatus: "Delivered", returnReceived: "11-Dec-2026" });
    expect(extract({ data: [{ sub_order_num: "E5_1", shipment_status: "In Transit" }] }, `${PANEL}/returns/returnTracking-intransit`).patches[0]).toMatchObject({ status: "Return in transit" });
    expect(extract({ data: [{ sub_order_num: "F6_1" }] }, `${PANEL}/returns/returnTracking-completed_lost`).patches[0]).toMatchObject({ status: "Return lost" });
  });

  it("marks a return delivered on an unknown tab as Returned", () => {
    const body = { data: [{ sub_order_num: "G7_1", shipment_status: "Delivered" }] };
    expect(extract(body, `${PANEL}/returns/returnTracking-something_new`).patches[0]).toMatchObject({ status: "Returned" });
  });

  it("reads claims", () => {
    const body = { tickets: [{ sub_order_id: "C3_1", ticket_id: "7938", status: "APPROVED", approved_amount: 860.4 }] };
    expect(extract(body, `${PANEL}/claims`).patches[0]).toMatchObject({
      status: "Claim approved",
      claimRaised: "Yes",
      claimStatus: "Approved (ticket 7938); Rs 860.4 paid",
    });
  });

  it("reads Meesho's real orders list (Ready to Ship)", () => {
    // Shape recorded from the panel's /api/fulfillment/orders response.
    const body = parseJsonSafe(`{"total_count": 9, "cursor": "x", "data": [{
      "shipment_type": "forward", "id": "357068908288065344_1_FORWARD", "sub_order_num": "357068908288065344_1",
      "name": "High Quality Elephant Soft Silk Saree", "quantity": "1", "variation": "Free Size",
      "product_sku": "1249119229_12", "product_id": "5F4F2D9B0B", "expected_dispatch_date_iso": "2026-11-26",
      "sla_status": "breaching_soon", "is_express": "False", "label": "Downloaded" }]}`);
    const { patches } = extract(body, `${PANEL}/orders/ready-to-ship`);
    expect(patches).toHaveLength(1);
    expect(patches[0]).toMatchObject({
      subOrderId: "357068908288065344_1",
      sku: "1249119229_12",
      size: "Free Size",
      qty: 1,
      dispatchDate: "26-Nov-2026",
      status: "Ready to Ship",
      breaching: true,
      adOrder: false,
    });
  });

  it("reads the order date from Meesho's created_iso", () => {
    const body = {
      data: { groups: [{ orders: [{ created_iso: "2026-11-29T16:54:46+0530", sub_orders: [{ sub_order_num: "358000000000000001_1" }] }] }] },
    };
    expect(extract(body, `${PANEL}/orders/pending`).patches[0]!.orderDate).toBe("29-Nov-2026");
    expect(extract(body, `${PANEL}/claims`).patches[0]!.orderDate).toBeNull();
  });

  it("keeps a claim's reply as plain text with its reopen date", () => {
    const body = { data: [{ sub_order_num: "345016650220249472_1", ticket_id: "77", ticket_status: "Rejected", issue: "Wrong return",
      last_update: "<p>Dear Supplier,<br><br>Claim&nbsp;rejected.</p>", reopen_validity: "2026-12-12", reopen_valid: true,
      created_date: "2026-12-03T10:00:00", modified_at: "2026-12-07T09:00:00" }] };
    expect(extract(body, `${PANEL}/claims`).patches[0]!.claim).toEqual({
      ticket: "77", status: "Rejected", issue: "Wrong return", reply: "Dear Supplier, Claim rejected.",
      reopenTill: "12-Dec-2026", canReopen: true, updated: "2026-12-07T09:00:00",
    });
  });

  it("reads Meesho's real claims list without taking the ticket date as the order date", () => {
    const body = parseJsonSafe(`{"data": [{
      "product": {"name": "Elegant Luxury Soft Silk Saree", "sku": "LSS-SKS-MC-004", "quantity": "1", "variation": "Free Size"},
      "issue": "I have received used product as return", "order_num": "345016650220249472",
      "sub_order_num": "345016650220249472_1", "awb_num": "1490711975458971", "ticket_status": "Rejected",
      "ticket_id": "793876225282", "created_date": "2026-11-05T16:27:06" }]}`);
    const p = extract(body, `${PANEL}/claims`).patches[0]!;
    expect(p).toMatchObject({
      subOrderId: "345016650220249472_1",
      sku: "LSS-SKS-MC-004",
      status: "Claim rejected",
      claimStatus: "Rejected (ticket 793876225282)",
      claimDate: "05-Nov-2026",
      orderDate: null,
    });
  });

  it("reads prices on inventory pages", () => {
    const body = { catalogs: [{ supplier_sku: "KOLAM-PINK", variations: [{ variation: "Free Size", meesho_price: 799 }] }] };
    const { prices, patches } = extract(body, "https://supplier.meesho.com/panel/v3/new/services/x/inventory/search");
    expect(patches).toHaveLength(0);
    expect(prices).toContainEqual({ sku: "KOLAM-PINK", size: "Free Size", price: 799 });
  });

  it("reads Meesho's real inventory list, where empty values are the text None", () => {
    // Shape recorded from /api/services/catalogManagement/fetchAllStockV2Catalogs.
    const body = parseJsonSafe(`{"catalogs": [{"id": "624670757", "category": "Shirts", "name": "Pretty Graceful Men Shirts",
      "products": [
        {"id": "1169485485", "style_id": "3ylgo-aDuVCq1Es014", "sku_id": "None", "name": "Pure cotton shirt ",
         "variation": "S", "inventory": "10", "selling_price": "1699", "meesho_price": "1699", "meesho_wdrp_price": "1671",
         "transfer_price": "None"},
        {"id": "1169485486", "style_id": "3ylgo-bbb", "sku_id": "VS-FS-09-BLUSH", "name": "Vesti shirt",
         "variation": "XL", "meesho_price": "700"}
      ]}], "pagination": {"page_size": "10", "total_results": "348"}}`);
    const { prices } = extract(body, "https://supplier.meesho.com/panel/v3/new/services/abc/inventory");
    expect(prices).toContainEqual({ sku: "3ylgo-aDuVCq1Es014", size: "S", price: 1699 });
    expect(prices).toContainEqual({ sku: "VS-FS-09-BLUSH", size: "XL", price: 700 });
    expect(prices).toContainEqual({ sku: "3ylgo-bbb", size: "XL", price: 700 });
    expect(prices.some((p) => p.sku === "None")).toBe(false);
  });

  it("takes nothing from a support ticket (its title is the issue, not the product)", () => {
    // Shape recorded from /api/experience/support/fetchTicket.
    const body = parseJsonSafe(`{"meta": {"status": "SUCCESS"}, "data": {"ticket_id": "793876225282",
      "title": "I have received used product as return", "status": "Closed",
      "details": [{"key": "sub_order_number", "value": "345016650220249472_1"}],
      "subOrderNum": "345016650220249472_1", "category_title": "Returns/RTO & Exchange"}}`);
    const url = "https://supplier.meesho.com/panel/v3/new/experience/abc/support/ticket/793876225282";
    expect(pageKindFromUrl(url)).toEqual({ kind: "ticket" });
    expect(extract(body, url).patches).toEqual([]);
  });

  it("never uses a bare title as the product name", () => {
    const body = { rows: [{ sub_order_num: "357000000000000001_1", title: "Some heading", status: "pending" }] };
    expect(extract(body, `${PANEL}/orders/pending`).patches[0]!.product).toBeNull();
  });

  it("ignores responses without orders", () => {
    expect(extract({ user: { id: 1, name: "x" } }, `${PANEL}/orders/pending`).patches).toHaveLength(0);
  });
});
