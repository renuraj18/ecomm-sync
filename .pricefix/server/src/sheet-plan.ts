import { composeNotes } from "./merge.js";
import type { OrderRow } from "./types.js";

/**
 * Works out which cells to change in a firm's sync tab. Pure: no network.
 *
 * - Rows are matched by Sub-order ID. New sub-orders are appended with every column.
 * - A row already in the sheet only gets its status columns updated (Status,
 *   Notes, delivery, return and claim columns). Price, SKU, product, size,
 *   quantity, dates and the rest stay as the sheet has them.
 * - A blank value never clears a cell the sheet already has.
 * - Notes are only replaced when the cell is empty or still holds what the
 *   server wrote last time, so notes typed by hand stay.
 */

export type CellValue = string | number;
type Kind = "text" | "number" | "date";

interface Column {
  header: string;
  kind: Kind;
  value: (o: OrderRow, firm: string) => string | number | null;
  /** Also updated on rows already in the sheet (the order's status columns). */
  status?: boolean;
}

export const COLUMNS: Column[] = [
  { header: "Date", kind: "date", value: (o) => o.orderDate },
  { header: "Firm", kind: "text", value: (_o, firm) => firm },
  { header: "Platform", kind: "text", value: (o) => o.platform },
  { header: "Sub-order ID", kind: "text", value: (o) => o.subOrderId },
  { header: "SKU ID", kind: "text", value: (o) => o.sku },
  { header: "Product", kind: "text", value: (o) => o.product },
  { header: "Size", kind: "text", value: (o) => o.size },
  { header: "Qty", kind: "number", value: (o) => o.qty },
  { header: "Price (Rs)", kind: "number", value: (o) => o.price },
  { header: "Dispatch Date", kind: "date", value: (o) => o.dispatchDate },
  { header: "Status", kind: "text", value: (o) => o.status, status: true },
  { header: "Notes", kind: "text", value: (o) => composeNotes(o) || null, status: true },
  { header: "Delivery Status", kind: "text", value: (o) => o.deliveryStatus, status: true },
  { header: "Return Type", kind: "text", value: (o) => o.returnType, status: true },
  { header: "Courier Return Charge (Rs)", kind: "number", value: (o) => o.courierReturnCharge, status: true },
  { header: "Customer Return Charge (Rs)", kind: "number", value: (o) => o.customerReturnCharge, status: true },
  { header: "Claim Raised", kind: "text", value: (o) => o.claimRaised, status: true },
  { header: "Claim Status", kind: "text", value: (o) => o.claimStatus, status: true },
];

/** Keeps text as text when the sheet parses input (IDs like 00123, values starting with =). */
export function encode(kind: Kind, v: string | number): CellValue {
  if (kind === "number") return typeof v === "number" ? v : Number(v);
  if (kind === "date") return String(v);
  const s = String(v);
  if (/^[=+\-@']/.test(s) || /^[\d\s.,/:-]+$/.test(s)) return `'${s}`;
  return s;
}

function same(kind: Kind, existing: string, v: string | number): boolean {
  const e = existing.trim();
  if (kind === "number") {
    const n = Number(e.replace(/[₹,\s]/g, ""));
    return e !== "" && Number.isFinite(n) && n === Number(v);
  }
  return e.toLowerCase() === String(v).trim().toLowerCase();
}

export interface CellUpdate {
  row: number; // 1-based sheet row
  col: number; // 0-based column
  value: CellValue;
}

export interface SheetPlan {
  updates: CellUpdate[];
  appends: CellValue[][];
  /** Sub-order id -> Notes text the sheet holds after this plan (for the next run). */
  notesWritten: Map<string, string | null>;
  missingColumns: string[];
}

export function buildSheetPlan(
  sheet: string[][],
  orders: OrderRow[],
  firm: string,
  today: string,
): SheetPlan {
  const header = (sheet[0] ?? []).map((h) => h.trim());
  const colIndex = new Map(header.map((h, i) => [h.toLowerCase(), i]));
  const missingColumns = COLUMNS.filter((c) => !colIndex.has(c.header.toLowerCase())).map((c) => c.header);
  const subCol = colIndex.get("sub-order id");
  if (subCol === undefined) {
    return { updates: [], appends: [], notesWritten: new Map(), missingColumns };
  }

  const rowOf = new Map<string, number>();
  sheet.forEach((r, i) => {
    if (i === 0) return;
    const id = (r[subCol] ?? "").trim();
    if (id && !rowOf.has(id)) rowOf.set(id, i);
  });

  const updates: CellUpdate[] = [];
  const appends: CellValue[][] = [];
  const notesWritten = new Map<string, string | null>();
  const width = header.length;

  for (const o of orders) {
    // Meesho may send an id without the "_1" line suffix the sheet uses.
    const idx = rowOf.get(o.subOrderId) ?? (o.subOrderId.includes("_") ? undefined : rowOf.get(`${o.subOrderId}_1`));
    if (idx === undefined) {
      const out: CellValue[] = new Array(width).fill("");
      for (const c of COLUMNS) {
        const ci = colIndex.get(c.header.toLowerCase());
        if (ci === undefined) continue;
        const v = c.header === "Date" ? (o.orderDate ?? today) : c.value(o, firm);
        if (v !== null && v !== "") out[ci] = encode(c.kind, v);
      }
      appends.push(out);
      notesWritten.set(o.subOrderId, composeNotes(o) || null);
      continue;
    }
    const existing = sheet[idx] ?? [];
    for (const c of COLUMNS) {
      if (!c.status) continue;
      const ci = colIndex.get(c.header.toLowerCase());
      if (ci === undefined) continue;
      const v = c.value(o, firm);
      const cur = existing[ci] ?? "";
      if (c.header === "Notes") {
        const mine = v === null ? "" : String(v);
        const ours = cur.trim() === "" || cur.trim() === (o.sheetNotes ?? "").trim();
        if (mine && ours && !same("text", cur, mine)) {
          updates.push({ row: idx + 1, col: ci, value: encode("text", mine) });
          notesWritten.set(o.subOrderId, mine);
        } else {
          notesWritten.set(o.subOrderId, ours && mine ? mine : o.sheetNotes);
        }
        continue;
      }
      if (v === null || v === "") continue;
      if (!same(c.kind, cur, v)) updates.push({ row: idx + 1, col: ci, value: encode(c.kind, v) });
    }
  }
  return { updates, appends, notesWritten, missingColumns };
}

export function columnLetter(col: number): string {
  let n = col + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function quoteTab(tab: string): string {
  return `'${tab.replace(/'/g, "''")}'`;
}
