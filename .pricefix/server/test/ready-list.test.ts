import { describe, expect, it } from "vitest";
import { completeLists, readyPart } from "../src/ready-list.js";

const MEESHO = "https://supplier.meesho.com/panel/v3/new/fulfillment/a/orders/ready-to-ship";
const API = "https://supplier.meesho.com/api/fulfillment/orders";
const cursor = (filter: unknown) => btoa(JSON.stringify({ filter, search_after_param: [] }));
const NO_FILTER = { sku: null, sub_order_num: null, dispatch_date: null, label_downloaded: null };
const list = (total: number, ids: string[], filter: unknown = null) =>
  readyPart({ total_count: total, cursor: cursor(filter), data: { groups: [{ orders: ids.map((sub_order_num) => ({ sub_order_num })) }] } }, MEESHO, API);
const meesho = (total: number, ...ids: string[]) => list(total, ids)!;

const AMAZON = "https://sellercentral.amazon.in/orders-v3/mfn/shipped/easyship?page=1";
const search = (query: string) => `https://sellercentral.amazon.in/orders-api/search?limit=15&${query}`;
const SHIPPED = search("offset=0&orderStatus=shipped&program=easyship");
const az = (id: string, orderFulfillmentStatus = "WaitingForPickUp") => ({ amazonOrderId: id, orderFulfillmentStatus });
const ID = "405-0000000-0000001";

describe("ready list", () => {
  it("joins Meesho's parts and needs all of them", () => {
    const head = meesho(3, "100000_1", "100000_2");
    const rest = meesho(0, "200000_1");
    expect(completeLists([head, rest]).get("Meesho")).toEqual(["100000_1", "100000_2", "200000_1"]);
    expect(completeLists([head]).size).toBe(0);
    expect(completeLists([rest]).size).toBe(0);
    expect(completeLists([meesho(0)]).size).toBe(0);
    // Two snapshots that disagree on the size.
    expect(completeLists([meesho(1, "100000_1"), meesho(2, "100000_1", "200000_1")]).size).toBe(0);
  });

  it("takes only Meesho's whole tab, never a filtered view or a search", () => {
    expect(completeLists([list(2, ["100000_1", "200000_1"], NO_FILTER)!]).get("Meesho")).toEqual(["100000_1", "200000_1"]);
    // Filtered to today's dispatches, or searched for one order: not the whole list.
    expect(list(1, ["100000_1"], { ...NO_FILTER, dispatch_date: { min: "2026-12-11", max: "2026-12-11" } })).toBeNull();
    expect(list(1, ["100000_1"], { ...NO_FILTER, sub_order_num: "100000_1" })).toBeNull();
    expect(list(1, ["100000_1"], { ...NO_FILTER, label_downloaded: true })).toBeNull();
    // No cursor, or one that can't be read: not trusted.
    expect(readyPart({ total_count: 1, data: { groups: [{ orders: [{ sub_order_num: "100000_1" }] }] } }, MEESHO, API)).toBeNull();
    expect(readyPart({ total_count: 1, cursor: "not base64 json", data: { groups: [] } }, MEESHO, API)).toBeNull();
  });

  it("reads Meesho only from the ready-to-ship list", () => {
    expect(readyPart({ total_count: 0 }, MEESHO.replace("ready-to-ship", "pending"), API)).toBeNull();
    expect(readyPart({ requestsSeen: [] }, MEESHO, "extension:requests-seen")).toBeNull();
  });

  it("takes a whole Amazon pickup list, empty or not", () => {
    expect(completeLists([readyPart({ orders: [az(ID)], total: 1 }, AMAZON, SHIPPED)!]).get("Amazon")).toEqual([ID]);
    expect(completeLists([readyPart({ orders: [], total: 0 }, AMAZON, SHIPPED)!]).get("Amazon")).toEqual([]);
  });

  it("ignores partial or different Amazon searches", () => {
    expect(readyPart({ orders: [az(ID)], total: 20 }, AMAZON, SHIPPED)).toBeNull();
    expect(readyPart({ orders: [az(ID, "PickedUp")], total: 1 }, AMAZON, SHIPPED)).toBeNull();
    expect(readyPart({ orders: [], total: 0 }, AMAZON, search("offset=15&orderStatus=shipped&program=easyship"))).toBeNull();
    expect(readyPart({ orders: [], total: 0 }, AMAZON, search("offset=0&orderStatus=unshipped&program=easyship"))).toBeNull();
    expect(readyPart({ orders: [], total: 0 }, AMAZON, search("offset=0&orderStatus=shipped&program=selfship"))).toBeNull();
  });
});
