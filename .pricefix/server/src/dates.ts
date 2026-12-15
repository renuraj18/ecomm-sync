const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const IST_OFFSET_MS = 330 * 60 * 1000;

/** Formats a moment as the sheet's date style (26-Nov-2026), in India time. */
export function formatSheetDate(ms: number): string {
  const d = new Date(ms + IST_OFFSET_MS);
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${day}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
}

/**
 * The clock time (HH:MM, India) in the same kinds of value. Null when the value
 * holds only a day.
 */
export function normalizeTime(value: unknown): string | null {
  const s = typeof value === "string" ? value.trim() : value;
  const clock = (ms: number) => new Date(ms + IST_OFFSET_MS).toISOString().slice(11, 16);
  if (typeof s === "number" || (typeof s === "string" && /^(\d{10}|\d{13})$/.test(s))) {
    const n = Number(s);
    return Number.isFinite(n) && n > 1e9 ? clock(n > 1e12 ? n : n * 1000) : null;
  }
  const iso = typeof s === "string" ? s.match(/^\d{4}-\d{2}-\d{2}[T ](\d{2}:\d{2})(?::[\d.]+)?(Z|[+-]\d{2}:?\d{2})?$/) : null;
  if (!iso) return null;
  // Without a time zone it is already India time.
  if (!iso[2]) return iso[1]!;
  const ms = Date.parse(s as string);
  return Number.isNaN(ms) ? null : clock(ms);
}

/**
 * Turns whatever a panel response holds for a date (epoch seconds or ms,
 * ISO text, "27 Nov 2026", "27-Nov-2026", "27/11/2026") into 27-Nov-2026.
 * Returns null when it cannot tell.
 */
export function normalizeDate(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value > 1e12) return formatSheetDate(value);
    if (value > 1e9) return formatSheetDate(value * 1000);
    return null;
  }
  if (typeof value !== "string") return null;
  const s = value.trim();
  if (/^\d{10}$/.test(s)) return formatSheetDate(Number(s) * 1000);
  if (/^\d{13}$/.test(s)) return formatSheetDate(Number(s));
  const dmy = s.match(/^(\d{1,2})[-/ ]([A-Za-z]{3,9}|\d{1,2})[-/ ,]+(\d{4})/);
  if (dmy) {
    const day = Number(dmy[1]);
    const monthPart = dmy[2]!;
    const year = Number(dmy[3]);
    const month = /^\d+$/.test(monthPart)
      ? Number(monthPart) - 1
      : MONTHS.findIndex((m) => m.toLowerCase() === monthPart.slice(0, 3).toLowerCase());
    if (month >= 0 && month < 12 && day >= 1 && day <= 31) {
      return `${String(day).padStart(2, "0")}-${MONTHS[month]}-${year}`;
    }
    return null;
  }
  // ISO without a time zone is already India time: keep the calendar day as written.
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ][\d:.]+)?$/);
  if (iso) return `${iso[3]}-${MONTHS[Number(iso[2]) - 1]}-${iso[1]}`;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : formatSheetDate(ms);
}
