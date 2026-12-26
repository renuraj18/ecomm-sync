/** Product photos: links to the three seller sites' image servers, never the pictures themselves. */
import { UserError } from "./errors.js";

export const IMAGE_HOSTS = ["images.meesho.com", "img.fkcdn.com", "m.media-amazon.com"];

/** The link, if it is an https address on one of those servers. */
export function imageUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 500) return null;
  try {
    const u = new URL(value);
    return u.protocol === "https:" && IMAGE_HOSTS.includes(u.hostname) ? u.href : null;
  } catch {
    return null;
  }
}

/** SQL for the photo of a row of `orders`: its own, else one from another order for the same SKU. */
export const IMAGE_OF_ORDER = `COALESCE(
  (SELECT i.url FROM order_images i WHERE i.firm = orders.firm AND i.sub_order_id = orders.sub_order_id),
  (SELECT i.url FROM orders o JOIN order_images i ON i.firm = o.firm AND i.sub_order_id = o.sub_order_id
    WHERE o.firm = orders.firm AND o.platform = orders.platform AND TRIM(o.sku) = TRIM(orders.sku) LIMIT 1))`;

/** Names one seller SKU of one platform and firm, whatever the spacing and case of the SKU. */
export const photoKey = (s: { platform: string; firm: string; sku: string }) => `${s.platform}\n${s.firm}\n${s.sku.trim().toLowerCase()}`;

/** A photo of every seller SKU that has one, by photoKey. */
export async function skuPhotos(db: D1Database): Promise<Map<string, string>> {
  const { results } = await db
    .prepare(
      `SELECT o.platform, o.firm, TRIM(o.sku) AS sku, MAX(i.url) AS url
       FROM order_images i JOIN orders o ON o.firm = i.firm AND o.sub_order_id = i.sub_order_id
       WHERE TRIM(COALESCE(o.sku, '')) <> '' GROUP BY o.platform, o.firm, TRIM(o.sku) COLLATE NOCASE`,
    )
    .all<{ platform: string; firm: string; sku: string; url: string }>();
  return new Map(results.map((r) => [photoKey(r), r.url]));
}

/** The largest photo the admin page takes through the server. */
const PHOTO_MAX_BYTES = 1_500_000;

/**
 * A product photo fetched through the server, so the admin page can save it: the
 * seller sites' picture servers can't be read by the page directly. Only the photo
 * hosts above are fetched, and redirects are refused.
 */
export async function photoResponse(value: unknown): Promise<Response> {
  const src = imageUrl(value);
  if (!src) throw new UserError("That is not a product photo link.");
  // "manual" (the Workers option): a redirect comes back as a 3xx, which is not ok, so it is refused.
  const res = await fetch(src, { redirect: "manual", headers: { accept: "image/*" } });
  const type = res.headers.get("content-type") ?? "";
  if (!res.ok || !type.startsWith("image/")) throw new UserError("The photo could not be read.");
  const body = await res.arrayBuffer();
  if (body.byteLength > PHOTO_MAX_BYTES) throw new UserError("That photo is too large to export.");
  return new Response(body, { headers: { "content-type": type, "cache-control": "private, max-age=3600" } });
}
