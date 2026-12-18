// Invoice text parser.
//
// The input is a small, strict, line-oriented layout:
//
//   Invoice: INV-201
//   Date: 2026-12-10
//   Currency: INR
//   Vendor: Cable Co          (optional)
//   Item: Cable | 2 | 120.50
//   Item: Clip | 1 | 0.00
//   Total: 241.00
//
// Every line is `Key: value`. Item lines are `name | quantity | unit price`.
// Money is integer cents internally, and the total must reconcile exactly with
// the line items, so a typo is reported instead of stored.

export class InvoiceError extends Error {
  constructor(message, code = "invalid_invoice") {
    super(message);
    this.name = "InvoiceError";
    this.code = code;
    this.status = 400;
  }
}

const MONEY = /^[0-9]{1,9}\.[0-9]{2}$/;
const CURRENCY = /^[A-Z]{3}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const REQUIRED = ["Invoice", "Date", "Currency", "Total"];
const OPTIONAL = ["Vendor", "Reference"];
const MAX_TEXT = 20000;
const MAX_ITEMS = 200;

export function cents(raw) {
  const value = String(raw).trim();
  if (!MONEY.test(value)) throw new InvoiceError("Money fields need two decimal places, like 120.50.", "invalid_money");
  return Number(value.replace(".", ""));
}

function isoDate(raw) {
  const value = String(raw).trim();
  if (!DATE.test(value)) throw new InvoiceError("Dates must look like 2026-12-10.", "invalid_date");
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new InvoiceError(`${value} is not a real calendar date.`, "invalid_date");
  }
  return value;
}

/**
 * Parse invoice text into a structured, reconciled record.
 * Throws InvoiceError with a machine-readable code for anything that does not add up.
 */
export function parseInvoice(text) {
  if (typeof text !== "string" || !text.trim()) throw new InvoiceError("Paste the invoice text first.", "empty");
  if (text.length > MAX_TEXT) throw new InvoiceError(`Invoice text is limited to ${MAX_TEXT} characters.`, "too_large");

  const fields = new Map();
  const items = [];
  let lineNumber = 0;

  for (const line of text.split(/\r?\n/)) {
    lineNumber += 1;
    if (!line.trim()) continue;
    const separator = line.indexOf(":");
    if (separator <= 0) throw new InvoiceError(`Line ${lineNumber} needs a "Label: value" shape.`, "bad_line");
    const key = line.slice(0, separator).trim();
    const raw = line.slice(separator + 1).trim();

    if (key === "Item") {
      const parts = raw.split("|").map(part => part.trim());
      if (parts.length !== 3) throw new InvoiceError(`Line ${lineNumber}: an item is "name | quantity | price".`, "bad_item");
      const [name, quantity, price] = parts;
      if (!name) throw new InvoiceError(`Line ${lineNumber}: the item needs a name.`, "bad_item");
      if (!/^[1-9][0-9]{0,5}$/.test(quantity)) throw new InvoiceError(`Line ${lineNumber}: quantity must be a whole number from 1 to 999999.`, "bad_quantity");
      if (items.length >= MAX_ITEMS) throw new InvoiceError(`An invoice is limited to ${MAX_ITEMS} line items.`, "too_many_items");
      items.push({ name: name.slice(0, 120), quantity: Number(quantity), unit_cents: cents(price) });
      continue;
    }

    if (!REQUIRED.includes(key) && !OPTIONAL.includes(key)) {
      throw new InvoiceError(`Line ${lineNumber}: "${key}" is not a field this parser knows.`, "unknown_field");
    }
    if (fields.has(key)) throw new InvoiceError(`Line ${lineNumber}: ${key} appears twice.`, "duplicate_field");
    fields.set(key, raw);
  }

  for (const key of REQUIRED) {
    if (!fields.get(key)) throw new InvoiceError(`Add a "${key}:" line.`, "missing_field");
  }
  if (!items.length) throw new InvoiceError("Add at least one Item line.", "missing_items");

  const currency = fields.get("Currency").trim();
  if (!CURRENCY.test(currency)) throw new InvoiceError("Currency must be a three-letter code, like INR or USD.", "invalid_currency");

  const total_cents = cents(fields.get("Total"));
  const subtotal_cents = items.reduce((sum, item) => sum + item.quantity * item.unit_cents, 0);
  if (subtotal_cents !== total_cents) {
    const difference = total_cents - subtotal_cents;
    throw new InvoiceError(
      `The total does not match the line items: items add up to ${formatCents(subtotal_cents)}, the invoice says ${formatCents(total_cents)} (${difference > 0 ? "over" : "under"} by ${formatCents(Math.abs(difference))}).`,
      "total_mismatch"
    );
  }

  return {
    invoice: fields.get("Invoice").slice(0, 64),
    date: isoDate(fields.get("Date")),
    currency,
    vendor: (fields.get("Vendor") || "").slice(0, 120),
    reference: (fields.get("Reference") || "").slice(0, 120),
    items,
    subtotal_cents,
    total_cents
  };
}

export function formatCents(value, currency = "") {
  const sign = value < 0 ? "-" : "";
  const absolute = Math.abs(value);
  const whole = Math.floor(absolute / 100);
  const fraction = String(absolute % 100).padStart(2, "0");
  return `${sign}${currency ? currency + " " : ""}${whole}.${fraction}`;
}

/** CSV export of stored documents, one row per line item. */
export function toCsv(rows) {
  const escape = value => {
    const text = String(value ?? "");
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const header = ["id", "invoice", "date", "currency", "vendor", "item", "quantity", "unit", "line_total", "invoice_total", "created_at"];
  const lines = [header.join(",")];
  for (const row of rows) {
    const items = Array.isArray(row.items) && row.items.length ? row.items : [{ name: "", quantity: "", unit_cents: "" }];
    for (const item of items) {
      lines.push([
        row.id,
        row.invoice,
        row.date,
        row.currency,
        row.vendor,
        item.name,
        item.quantity,
        item.unit_cents === "" ? "" : formatCents(item.unit_cents),
        item.unit_cents === "" ? "" : formatCents(item.quantity * item.unit_cents),
        formatCents(row.total_cents),
        row.created_at
      ].map(escape).join(","));
    }
  }
  return lines.join("\n") + "\n";
}
