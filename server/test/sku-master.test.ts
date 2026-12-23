import { describe, expect, it } from "vitest";
import { betterMasters, firmForAccount, masterCost, parseComponents, suggest, type Master, type Product } from "../src/sku-master.js";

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

  it("offers a better master for SKUs linked to the wrong one", () => {
    const row = (sku: string, product: string, held: string | null) => ({ platform: "Meesho", firm: "A", sku, product, orders: 1, master: held });
    const right = [10, 11, 12, 13, 14, 15, 16, 17].map((n) => row(`VS-FS-${n}`, "Dhoti set", "VS"));
    const better = betterMasters([
      ...right, row("VS-FS-07", "Dhoti set", "KOL"), row("abc", "Vesti shirt (pure cotton)", "KOL"),
      row("VS-KOL", "Kolam saree", "KOL"), row("zzz-1", "Plain", "KOL"), row("VS-FS-08", "Dhoti set", null),
    ], masters.slice(0, 2), products);
    expect([...better]).toEqual([["Meesho\nA\nvs-fs-07", "VS"], ["Meesho\nA\nabc", "VS"]]);
  });

  it("suggests the same SKU elsewhere, else the only master whose name fits", () => {
    const row = (sku: string, product: string, held: string | null = null) => ({ platform: "Meesho", firm: "A", sku, product, orders: 1, master: held });
    expect(suggest(row("k-1", ""), [row("K1", "", "VS")], masters, products)).toBe("VS");
    expect(suggest(row("X", "Kolam silk saree"), [], masters, products)).toBe("KOL");
    expect(suggest(row("X", "Plain saree"), [], masters, products)).toBeNull();
  });
});
