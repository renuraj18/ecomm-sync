/**
 * Guesses the master SKU of a seller SKU from the ones already linked. It looks
 * for signs: the same SKU linked in another firm or site, the same catalog ID,
 * the same start of the code (VS-FS-…), a title like those of linked SKUs, and
 * the master's name in the title. Only a guess that at least two signs agree on,
 * that none speaks against and whose price fits is "sure" (linked by itself).
 */

export interface MatchSku {
  platform: string;
  firm: string;
  sku: string;
  product: string | null;
  /** What one piece sells for. */
  price?: number | null;
  /** Meesho catalog ID, Flipkart FSN or Amazon ASIN. */
  listingId?: string | null;
}
export interface LinkedSku extends MatchSku {
  master: string;
}
export interface MatchMaster {
  code: string;
  /** Product name and variety. */
  name: string;
}
export interface Guess {
  code: string;
  sure: boolean;
  why: string;
  /** Another master SKU some signs point to. */
  other: string | null;
  /** Many linked SKUs speak for it, so a link elsewhere is probably a mistake. */
  strong: boolean;
}

type Kind = "saree" | "shirt" | "couple" | "kids" | "blouse";
interface Sign {
  type: "sku" | "listing" | "start" | "title" | "alike" | "name";
  code: string;
  strength: number;
  /** Linked SKUs behind it. */
  count: number;
  text: string;
}

const list = (s: string) => new Set(s.split(" "));
const COLOURS = list("red green blue yellow pink purple maroon grey gray black white brown orange navy teal aqua sky royal dark light deep baby hot rani wine mint olive lime bottle emerald peacock rama gold golden mustard cream beige lavender violet magenta rust coffee dusty rose peach silver indigo mauve taupe periwinkle midnight ink charcoal steel plum berry coral turquoise multicolour ivory lemon leaf slate copper burgundy crimson forest sandal onion saffron pista pistachio bright medium pastel pastal off colour color");
const FILLER = list("for women men with and the of in to wear festive traditional elegant premium pongal sankranti christmas gifting function pooja wedding set new designer rich ethnic party special occasions occasion festival shanthi boutique tex key2global ideal perfect high quality latest womens mens indian south tamil family functions full half sleeve matching free size gift celebrations receptions engagements temple daily heritage festivals");
const SPELLINGS: Record<string, string> = {
  khadi: "kadhi", kadi: "kadhi", stripe: "stripes", striped: "stripes", kollam: "kolam", veshti: "vesti", dhoti: "vesti", mundu: "vesti",
  sarees: "saree", sari: "saree", shirts: "shirt", kuberan: "kubera", kubran: "kubera", kanjeevaram: "kanjivaram", vairavoosi: "vairaoosi",
  jimka: "jimki", jhumka: "jimki", boys: "kids", boy: "kids", elaphant: "elephant", tissu: "tissue", kerala: "kerela", bendex: "bentex",
};
/** Words in a master's name that many products share, so they tell nothing. */
const COMMON = list("soft silk saree vesti shirt combo cotton luxury semi self kanchi pattu warm butta kerela");
/** Fabrics and patterns that make a product a different one even when nothing linked says so yet. */
const TELLING = ["tissue", "trisha", "bentex", "tower", "mul", "checks", "checkered"];
/** Flipkart writes the titles itself: these words are on many different products. */
const FLIPKART_WORDS = list("banarasi kanjivaram printed woven art silk blend handloom solid casual");

const words = (t: string | null) => [...new Set((t ?? "").toLowerCase().replace(/[^a-z]+/g, " ").split(" ")
  .filter((w) => w.length > 2 && !COLOURS.has(w) && !FILLER.has(w)).map((w) => SPELLINGS[w] ?? w))];
const norm = (t: string | null) => (t ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** Saree, shirt, couple set…: only SKUs of the same kind are compared. Null when nothing says. */
export function kindOf(s: { sku: string; product: string | null }): Kind | null {
  const t = `${s.product ?? ""} ${s.sku.replace(/[_-]/g, " ")}`.toLowerCase();
  const saree = /\bsar(ee|i)/.test(t), shirt = /shirt|vesti|veshti|dhoti|mundu/.test(t);
  if (/\b(boys?|kids?|girls?)\b/.test(t)) return "kids";
  if ((saree && shirt) || /couple|husband|dhoti dupatta/.test(t)) return "couple";
  if (shirt || /^vs /.test(s.sku.replace(/[_-]/g, " ").toLowerCase())) return "shirt";
  if (/blouse/.test(t) && (!saree || /saree blouse|blouse for saree/.test(t))) return "blouse";
  return saree || s.product ? "saree" : null;
}

/** Starts that name the shop or the site, not the product. */
const SHOP_STARTS = /^(k2|k2g|st|fk|ss|amz|\d+)$/;

/** Codes the site or a random generator made: how they start says nothing. */
const madeUp = (sku: string) => /^(3ylgo|fx6ao)-/.test(sku) || /^\d{6,}(_\d+)?$/.test(sku) ||
  (/^[\w-]{8}$/.test(sku) && /[a-z]/.test(sku) && /[A-Z0-9]/.test(sku) && !/^[a-z]+\d*$/i.test(sku));

interface Read<T extends MatchSku = MatchSku> {
  s: T;
  kind: Kind | null;
  words: string[];
  title: string;
  code: string;
  parts: string[];
}
function read<T extends MatchSku>(s: T): Read<T> {
  const flipkart = s.platform === "Flipkart";
  const own = madeUp(s.sku) ? [] : words(s.sku);
  return {
    s, kind: kindOf(s), code: norm(s.sku), title: flipkart ? "" : norm(s.product),
    words: [...new Set([...words(s.product).filter((w) => !flipkart || !FLIPKART_WORDS.has(w)), ...own])],
    parts: madeUp(s.sku) ? [] : s.sku.toLowerCase().split(/[-_ .]+/).filter(Boolean),
  };
}

const same = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();
function push<K, V>(m: Map<K, V[]>, k: K, v: V) {
  const held = m.get(k);
  if (held) held.push(v); else m.set(k, [v]);
}
function top(rows: Read<LinkedSku>[]): { code: string; n: number; share: number } | null {
  const votes = new Map<string, number>();
  for (const r of rows) votes.set(r.s.master, (votes.get(r.s.master) ?? 0) + 1);
  const best = [...votes].sort((a, b) => b[1] - a[1])[0];
  return best ? { code: best[0], n: best[1], share: best[1] / rows.length } : null;
}
const startOf = (parts: string[], n: number) => parts.slice(0, n).join("-");
const others = (n: number, one: string, many: string) => (n === 1 ? one : many.replace("#", String(n)));

/** Learns from the linked SKUs; the function it gives back guesses for one SKU, never using that SKU's own link. */
export function skuMatcher(linked: LinkedSku[], masters: MatchMaster[]): (s: MatchSku) => Guess | null {
  const rows = linked.map(read);
  const byCode = new Map<string, Read<LinkedSku>[]>(), byListing = new Map<string, Read<LinkedSku>[]>();
  const byStart = new Map<string, Read<LinkedSku>[]>(), byTitle = new Map<string, Read<LinkedSku>[]>();
  const byWord = new Map<string, Read<LinkedSku>[]>(), byMaster = new Map<string, Read<LinkedSku>[]>();
  const kinds = new Map<string, number>();
  const known = new Set<string>();
  for (const r of rows) {
    push(byMaster, r.s.master.toUpperCase(), r);
    push(byCode, r.code, r);
    if (r.s.listingId) push(byListing, `${r.s.platform}\n${r.s.listingId}`, r);
    for (let n = 1; n < r.parts.length; n++) push(byStart, startOf(r.parts, n), r);
    for (const w of words(r.s.product)) known.add(w);
    if (!r.kind) continue;
    kinds.set(r.kind, (kinds.get(r.kind) ?? 0) + 1);
    if (r.title.length > 10) push(byTitle, `${r.kind}\n${r.title}`, r);
    for (const w of r.words) push(byWord, `${r.kind}\n${w}`, r);
  }

  const named = masters.map((m) => {
    const all = words(m.name), need = all.filter((w) => !COMMON.has(w));
    const votes = new Map<Kind, number>();
    for (const r of byMaster.get(m.code.toUpperCase()) ?? []) if (r.kind) votes.set(r.kind, (votes.get(r.kind) ?? 0) + 1);
    const kind = [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? kindOf({ sku: "", product: m.name });
    return { code: m.code, need, kind, words: all };
  }).filter((m) => m.need.length);
  const telling = new Set([...TELLING, ...named.flatMap((m) => m.need)]);

  return (s) => {
    const r = read(s);
    // A word only this code has (a made-up part) would make it unlike everything.
    const own = r.words.filter((w) => known.has(w) || telling.has(w));
    const not = (list: Read<LinkedSku>[] | undefined) =>
      (list ?? []).filter((x) => !(x.s.platform === s.platform && x.s.firm === s.firm && x.s.sku.toLowerCase() === s.sku.toLowerCase()));
    const fits = (x: Read<LinkedSku>) => !x.kind || !r.kind || x.kind === r.kind;
    const signs: Sign[] = [];

    const twins = not(byCode.get(r.code)), twin = top(twins);
    if (twin?.share === 1 && r.code) {
      const at = twins[0]!.s;
      signs.push({ type: "sku", code: twin.code, strength: 1, count: twin.n, text: `the same SKU is on it in ${at.firm}${at.platform === s.platform ? "" : ` (${at.platform})`}` });
    }

    if (s.listingId) {
      const v = top(not(byListing.get(`${s.platform}\n${s.listingId}`)).filter(fits));
      if (v?.share === 1) signs.push({ type: "listing", code: v.code, strength: 1, count: v.n, text: s.platform === "Meesho" ? "the same Meesho catalog" : "the same listing" });
    }

    for (let n = r.parts.length - 1; n >= 1; n--) {
      const start = startOf(r.parts, n);
      if (n === 1 && (start.length < 2 || SHOP_STARTS.test(start))) break;
      const family = not(byStart.get(start)).filter(fits), v = top(family);
      if (!v) continue;
      const strength = v.share < 0.9 ? v.share * 0.7 : v.n >= 5 ? 0.95 : v.n >= 3 ? 0.85 : v.n >= 2 ? 0.7 : 0.5;
      const shown = s.sku.slice(0, start.length).toUpperCase();
      signs.push({ type: "start", code: v.code, strength, count: v.n, text: v.n === family.length
        ? others(v.n, `the other SKU starting ${shown} is on it`, `all # others starting ${shown} are on it`)
        : `${v.n} of ${family.length} others starting ${shown} are on it` });
      break;
    }

    if (r.kind) {
      const twinsByTitle = r.title.length > 10 ? not(byTitle.get(`${r.kind}\n${r.title}`)) : [], t = top(twinsByTitle);
      if (t) signs.push({ type: "title", code: t.code, strength: t.share === 1 ? (t.n >= 2 ? 0.9 : 0.8) : t.share * 0.6, count: t.n, text: "the same title" });

      // Titles alike: the words shared, a rare word counting more than a common one.
      const total = kinds.get(r.kind) ?? 0;
      const weigh = (w: string) => Math.max(0.05, Math.log((total + 1) / ((byWord.get(`${r.kind}\n${w}`)?.length ?? 0) + 0.5)));
      const mine = own.reduce((a, w) => a + weigh(w), 0), shared = new Map<Read<LinkedSku>, number>();
      for (const w of own) for (const x of byWord.get(`${r.kind}\n${w}`) ?? []) shared.set(x, (shared.get(x) ?? 0) + weigh(w));
      const keep = new Set(not([...shared.keys()]));
      const near = [...shared].filter(([x]) => keep.has(x))
        .map(([x, both]) => ({ x, like: both / (mine + x.words.reduce((a, w) => a + weigh(w), 0) - both) }))
        .filter((x) => x.like > 0.3).sort((a, b) => b.like - a.like).slice(0, 7);
      if (near.length >= 2 && own.length >= 2) {
        const v = top(near.map((n) => n.x))!, like = near.reduce((a, n) => a + n.like, 0) / near.length;
        signs.push({ type: "alike", code: v.code, strength: v.share * (0.45 + 0.5 * like), count: v.n, text: "titles like it are on it" });
      }

      if (s.platform !== "Flipkart") {
        const have = new Set([...own, ...words(s.product)]);
        const hits = named.filter((m) => m.kind === r.kind && m.need.every((w) => have.has(w)));
        const most = Math.max(0, ...hits.map((m) => m.need.length)), best = hits.filter((m) => m.need.length === most);
        if (best.length === 1) signs.push({ type: "name", code: best[0]!.code, strength: 0.6, count: 1, text: `the title says ${best[0]!.need.join(" and ")}` });
      }
    }
    if (!signs.length) return null;

    const score = new Map<string, number>();
    for (const x of signs) score.set(x.code, 1 - (1 - (score.get(x.code) ?? 0)) * (1 - x.strength));
    const ranked = [...score].sort((a, b) => b[1] - a[1]), code = ranked[0]![0], other = ranked[1]?.[0] ?? null;
    if (ranked[0]![1] < 0.4) return null;
    const agree = signs.filter((x) => x.code === code), against = signs.filter((x) => x.code !== code);

    const doubts: string[] = [];
    if (against.length) doubts.push(`but for ${against[0]!.code}, ${against[0]!.text}`);
    /** Nearly all of many SKUs that start the same way, however short that start, are on it. */
    const family = (c: string) => r.parts.some((_, n) => {
      if (n < 1 || (n === 1 && SHOP_STARTS.test(r.parts[0]!))) return false;
      const v = top(not(byStart.get(startOf(r.parts, n))).filter(fits));
      return v !== null && same(v.code, c) && v.n >= 10 && v.share >= 0.85;
    });
    const siblings = not(byMaster.get(code.toUpperCase()));
    const twinned = agree.some((x) => x.type === "sku");
    const masterWords = new Set(masters.filter((m) => same(m.code, code)).flatMap((m) => words(m.name)));
    for (const w of new Set([...own, ...words(s.product)])) {
      if (twinned || !telling.has(w) || masterWords.has(w) || (s.platform === "Flipkart" && FLIPKART_WORDS.has(w))) continue;
      if (siblings.filter((x) => x.words.includes(w)).length < siblings.length * 0.1) doubts.push(`but it says ${w}`);
    }
    const prices = siblings.filter((x) => x.kind === r.kind && (x.s.price ?? 0) > 0).map((x) => x.s.price!).sort((a, b) => a - b);
    const usual = prices[prices.length >> 1];
    if (usual && s.price && Math.abs(s.price - usual) > usual * 0.22) doubts.push(`but it sells at ₹${Math.round(s.price)} and the others near ₹${Math.round(usual)}`);
    const why = [...agree.map((x) => x.text), ...doubts].join(", ");
    return {
      code, other, why: why.charAt(0).toUpperCase() + why.slice(1),
      sure: !doubts.length && agree.length >= 2 && ranked[0]![1] >= 0.9,
      strong: !doubts.length && (agree.filter((x) => x.count >= 4 || x.type === "sku").length >= 2 || agree.some((x) => x.type === "alike" && x.count >= 7 && x.strength >= 0.85) || family(code)),
    };
  };
}

/** For linked SKUs that look wrongly linked, the master SKU each fits better, in the order given; null for the rest. */
export function doubtfulLinks(linked: LinkedSku[], guess: ReturnType<typeof skuMatcher>): (Guess | null)[] {
  return linked.map((s) => {
    const g = guess(s);
    return g && g.strong && !same(g.code, s.master) && !(g.other && same(g.other, s.master)) ? g : null;
  });
}
