import { describe, expect, it } from "vitest";
import { csvKind, parseComponents, planLinks, planMasters, type Master, type Product } from "../src/sku-master.js";

const products: Product[] = [
  { id: 1, name: "Kolam", category: "", variety: "", cost: 400 },
  { id: 2, name: "Vesti Shirt", category: "", variety: "cotton", cost: 250 },
];
const master = (code: string, productId: number, extra: Partial<Master> = {}): Master => ({
  code, productId, colour: "", type: "single", components: [], cost: null, ...extra,
});
const masters = [master("KOL", 1), master("VS", 2, { colour: "Wine" })];
const HEAD = ["Master SKU", "Product", "Variety", "Category", "Colour", "Combo parts", "Own cost", "Product cost", "Cost used"];

describe("SKU sheet import", () => {
  it("tells the two sheets apart by their headings", () => {
    expect(csvKind(HEAD)).toBe("masters");
    expect(csvKind(["Platform", "Firm", "Seller SKU", "Master SKU"])).toBe("links");
    expect(csvKind(["Platform", "Firm", "SKU", "Orders", "Product title", "Master SKU"])).toBe("links");
    expect(csvKind(["Name", "Price"])).toBeNull();
  });

  it("finds new, changed and unchanged master SKUs; blank cells keep what is saved", () => {
    const plan = planMasters([
      HEAD,
      ["kol", "", "", "", "", "", "", "", "400"],
      ["VS", "Vesti Shirt", "cotton", "", "", "", "275", "", ""],
      ["KOL-WINE", "Kolam Saree", "Cotton", "Saree", "Wine", "", "420", "", ""],
      ["COMBO", "Kolam Saree", "Cotton", "", "", "KOL-WINE + 2x VS", "", "", ""],
      ["BAD", "Kolam", "", "", "", "", "four fifty", "", ""],
      ["X", "Kolam", "", "", "", "NOPE", "", "", ""],
    ], products, masters);
    expect(plan.rows.map((r) => [r.key, r.status])).toEqual([
      ["KOL", "same"], ["VS", "changed"], ["KOL-WINE", "new"], ["COMBO", "new"], ["BAD", "error"], ["X", "error"],
    ]);
    expect(plan.rows[1]!.changes).toEqual([{ field: "Own cost", from: "none", to: "₹275" }]);
    // One new product for both rows that name it.
    expect(plan.products).toEqual([{ id: 3, name: "Kolam Saree", variety: "Cotton", category: "Saree", cost: null, isNew: true }]);
    expect(plan.masters.find((m) => m.code === "COMBO")).toMatchObject({ type: "combo", productId: 3, components: parseComponents("KOL-WINE + 2x VS") });
    expect(plan.masters.find((m) => m.code === "VS")).toMatchObject({ colour: "Wine", cost: 275, productId: 2 });
  });

  it("changes a product's cost once, from any of its rows", () => {
    const plan = planMasters([HEAD, ["KOL", "", "", "", "", "", "", "450", ""]], products, masters);
    expect(plan.rows[0]).toMatchObject({ status: "changed", changes: [{ field: "Product cost", from: "₹400", to: "₹450" }] });
    expect(plan.products).toMatchObject([{ id: 1, cost: 450 }]);
  });

  it("links seller SKUs and sets typed prices, skipping what it can't read", () => {
    const skus = [
      { platform: "Meesho", firm: "Key2Global", sku: "VS-01", master: null, price: 699 },
      { platform: "Meesho", firm: "Key2Global", sku: "VS-02", master: "VS", price: 699 },
    ];
    const plan = planLinks([
      ["Platform", "Firm", "Seller SKU", "Master SKU", "Selling price"],
      ["Meesho", "key2global", "vs-01", "vs", "699"],
      ["Meesho", "Key2Global", "VS-02", "VS", "₹749"],
      ["Meesho", "Key2Global", "VS-03", "", ""],
      ["Meesho", "Key2Global", "VS-04", "NOPE", ""],
      ["Ebay", "Key2Global", "VS-05", "VS", ""],
    ], skus, masters, ["Key2Global", "Shanthi Boutique"]);
    expect(plan.rows.map((r) => r.status)).toEqual(["new", "changed", "same", "error", "error"]);
    expect(plan.links).toEqual([{ platform: "Meesho", firm: "Key2Global", sku: "VS-01", master: "VS" }]);
    expect(plan.prices).toEqual([{ platform: "Meesho", firm: "Key2Global", sku: "VS-02", price: 749 }]);
  });
});
