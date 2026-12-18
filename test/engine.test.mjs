import test from "node:test";
import assert from "node:assert/strict";
import {parseInvoice, InvoiceError, formatCents, toCsv} from "../hosting/engine.mjs";

const SAMPLE = [
  "Invoice: INV-201",
  "Date: 2026-12-10",
  "Currency: INR",
  "Vendor: Cable Co",
  "Item: Cable | 2 | 120.50",
  "Total: 241.00"
].join("\n");

test("parses a reconciled invoice", () => {
  const invoice = parseInvoice(SAMPLE);
  assert.equal(invoice.invoice, "INV-201");
  assert.equal(invoice.date, "2026-12-10");
  assert.equal(invoice.currency, "INR");
  assert.equal(invoice.vendor, "Cable Co");
  assert.equal(invoice.total_cents, 24100);
  assert.equal(invoice.subtotal_cents, 24100);
  assert.deepEqual(invoice.items, [{name: "Cable", quantity: 2, unit_cents: 12050}]);
});

test("rejects a total that does not reconcile, and says by how much", () => {
  const wrong = SAMPLE.replace("Total: 241.00", "Total: 250.00");
  assert.throws(() => parseInvoice(wrong), (error) => {
    assert.ok(error instanceof InvoiceError);
    assert.equal(error.code, "total_mismatch");
    assert.match(error.message, /INR|241\.00/);
    assert.match(error.message, /9\.00/);
    return true;
  });
});

test("rejects malformed fields with specific messages", () => {
  const cases = [
    [SAMPLE.replace("Currency: INR", "Currency: rupees"), "invalid_currency"],
    [SAMPLE.replace("Date: 2026-12-10", "Date: 2026-02-30"), "invalid_date"],
    [SAMPLE.replace("Item: Cable | 2 | 120.50", "Item: Cable | 2 | 120.5"), "invalid_money"],
    [SAMPLE.replace("Item: Cable | 2 | 120.50", "Item: Cable | 0 | 120.50"), "bad_quantity"],
    [SAMPLE + "\nInvoice: INV-999", "duplicate_field"],
    [SAMPLE + "\nColour: red", "unknown_field"],
    [SAMPLE.replace("Vendor: Cable Co\n", ""), "ok"],
    ["", "empty"],
    ["Invoice: INV-1\nDate: 2026-12-10\nCurrency: INR\nTotal: 0.00", "missing_items"]
  ];
  for (const [text, code] of cases) {
    if (code === "ok") {
      assert.doesNotThrow(() => parseInvoice(text));
      continue;
    }
    assert.throws(() => parseInvoice(text), error => error.code === code, `${code} for ${JSON.stringify(text.slice(0, 40))}`);
  }
});

test("accepts optional vendor and reference fields", () => {
  const invoice = parseInvoice(SAMPLE.replace("Vendor: Cable Co", "Vendor: Cable Co\nReference: PO-77"));
  assert.equal(invoice.reference, "PO-77");
});

test("formats money and escapes CSV", () => {
  assert.equal(formatCents(24100, "INR"), "INR 241.00");
  assert.equal(formatCents(5), "0.05");
  const csv = toCsv([{
    id: "a1",
    invoice: "INV,1",
    date: "2026-12-10",
    currency: "INR",
    vendor: 'Cable "Co"',
    items: [{name: "Cable", quantity: 2, unit_cents: 12050}],
    total_cents: 24100,
    created_at: "2026-12-18T07:00:00.000Z"
  }]);
  const [, row] = csv.trim().split("\n");
  assert.match(row, /"INV,1"/);
  assert.match(row, /"Cable ""Co"""/);
  assert.match(row, /120\.50/);
  assert.match(row, /241\.00/);
});
