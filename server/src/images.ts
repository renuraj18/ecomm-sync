/** Product photos: links to the three seller sites' image servers, never the pictures themselves. */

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
