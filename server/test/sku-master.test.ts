import { describe, expect, it } from "vitest";
import { firmForAccount, masterCost, parseComponents, type Master, type Product } from "../src/sku-master.js";

const products: Product[] = [
  { id: 1, name: "Kolam", category: "", variety: "", cost: 400 },
  { id: 2, name: "Vesti Shirt", category: "", variety: "cotton", cost: 250 },
];
const master = (code: string, productId: number, extra: Partial<Master> = {}): Master => ({
  code, productId, colour: "", type: "single", components: [], cost: null, ...extra,
});
const masters = [master("KOL", 1), master("VS", 2), master("CC", 1, { type: "combo", components: parseComponents("KOL + 2x VS") })];

describe("SKU master", () => {
  it("costs come from the master SKU, its product, or a combo's parts", () => {
    expect(masterCost(masters, products, "kol")).toBe(400);
    expect(masterCost(masters, products, "CC")).toBe(900);
    expect(masterCost([master("A", 1, { type: "combo", components: parseComponents("A") })], products, "A")).toBeNull();
  });

  it("matches meesho-pnl account names to firms", () => {
    const firms = ["Key2Global", "Shanthi Boutique"];
    expect(firmForAccount("key2global", firms)).toBe("Key2Global");
    expect(firmForAccount("shanthi-tex", firms)).toBe("Shanthi Boutique");
    expect(firmForAccount("other", firms)).toBeNull();
  });
});
