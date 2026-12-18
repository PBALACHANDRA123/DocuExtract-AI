import test from "node:test";
import assert from "node:assert/strict";
import {fakeD1} from "./d1.mjs";
import {insertDocument, listDocuments, summarise, deleteDocument} from "../hosting/store.mjs";
import {parseInvoice} from "../hosting/engine.mjs";

const invoice = () => parseInvoice("Invoice: INV-1\nDate: 2026-12-10\nCurrency: INR\nItem: Cable | 1 | 10.00\nTotal: 10.00");

test("keyset pagination still returns every row when two are saved in the same millisecond", async () => {
  const db = fakeD1();
  const stamp = "2026-12-18T07:00:00.000Z";
  for (const id of ["a", "b", "c"]) {
    await insertDocument(db, "owner", invoice(), `hash-${id}`, id, stamp);
  }
  const first = await listDocuments(db, "owner", {limit: 2});
  assert.equal(first.documents.length, 2);
  assert.ok(first.nextCursor, "a full page must hand back a cursor");
  const second = await listDocuments(db, "owner", {limit: 2, cursor: first.nextCursor});
  assert.equal(second.documents.length, 1, "the row sharing a timestamp must still appear");
  const seen = new Set([...first.documents, ...second.documents].map(d => d.id));
  assert.equal(seen.size, 3);
});

test("deleting removes only that owner's row", async () => {
  const db = fakeD1();
  await insertDocument(db, "owner-a", invoice(), "h1", "id-1", "2026-12-18T07:00:00.000Z");
  assert.equal(await deleteDocument(db, "owner-b", "id-1"), false);
  assert.equal(await deleteDocument(db, "owner-a", "id-1"), true);
  const summary = await summarise(db, "owner-a");
  assert.deepEqual(summary.totals, []);
});
