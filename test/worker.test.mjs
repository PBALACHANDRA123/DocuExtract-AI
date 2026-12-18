import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fakeD1} from "./d1.mjs";

const ORIGIN = "https://docuextract.example";

async function loadWorker() {
  const dir = mkdtempSync(join(tmpdir(), "docuextract-"));
  const outfile = join(dir, "worker.mjs");
  await build({
    entryPoints: ["hosting/worker.mjs"],
    bundle: true,
    format: "esm",
    platform: "browser",
    outfile,
    loader: {".html": "text", ".css": "text", ".client": "text"}
  });
  const module = await import(new URL(`file://${outfile}`).href + `?t=${Date.now()}`);
  return {worker: module.default, cleanup: () => rmSync(dir, {recursive: true, force: true})};
}

const TEXT = "Invoice: INV-201\nDate: 2026-12-10\nCurrency: INR\nVendor: Cable Co\nItem: Cable | 2 | 120.50\nTotal: 241.00";
const TEXT2 = "Invoice: INV-202\nDate: 2026-12-11\nCurrency: INR\nItem: Clip | 3 | 10.00\nTotal: 30.00";

function as(owner) {
  return {"oai-authenticated-user-id": owner, "Content-Type": "application/json"};
}

const extract = (worker, env, owner, text) => worker.fetch(new Request(`${ORIGIN}/api/extract`, {
  method: "POST",
  headers: as(owner),
  body: JSON.stringify({text})
}), env);

test("session, health and static assets", async () => {
  const {worker, cleanup} = await loadWorker();
  const env = {DB: fakeD1()};
  try {
    const anonymous = await worker.fetch(new Request(`${ORIGIN}/api/session`), env);
    assert.deepEqual(await anonymous.json(), {signedIn: false});
    const signed = await worker.fetch(new Request(`${ORIGIN}/api/session`, {headers: as("user-1")}), env);
    assert.deepEqual(await signed.json(), {signedIn: true});

    const health = await worker.fetch(new Request(`${ORIGIN}/health`), env);
    assert.equal(health.status, 200);
    const body = await health.json();
    assert.equal(body.ok, true);
    assert.equal(body.db, true);

    const page = await worker.fetch(new Request(`${ORIGIN}/`), env);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /DocuExtract/);
    for (const asset of ["/app.js", "/style.css"]) {
      assert.equal((await worker.fetch(new Request(ORIGIN + asset), env)).status, 200, asset);
    }
    const metrics = await worker.fetch(new Request(`${ORIGIN}/metrics`), env);
    assert.match(await metrics.text(), /docuextract_requests_total/);
  } finally {
    cleanup();
  }
});

test("every API route except session needs a signed-in identity", async () => {
  const {worker, cleanup} = await loadWorker();
  const env = {DB: fakeD1()};
  try {
    const response = await worker.fetch(new Request(`${ORIGIN}/api/documents`), env);
    assert.equal(response.status, 401);
    const body = await response.json();
    assert.match(body.error, /Sign in/);
    assert.match(body.requestId, /^[0-9a-f-]{36}$/);
  } finally {
    cleanup();
  }
});

test("extract stores a document, dedupes identical text and lists it", async () => {
  const {worker, cleanup} = await loadWorker();
  const env = {DB: fakeD1()};
  try {
    const first = await extract(worker, env, "user-1", TEXT);
    assert.equal(first.status, 201);
    const created = await first.json();
    assert.equal(created.duplicate, false);
    assert.equal(created.document.invoice, "INV-201");

    const again = await extract(worker, env, "user-1", TEXT);
    assert.equal(again.status, 200);
    assert.equal((await again.json()).duplicate, true);

    const list = await worker.fetch(new Request(`${ORIGIN}/api/documents`, {headers: as("user-1")}), env);
    const page = await list.json();
    assert.equal(page.documents.length, 1);
    assert.equal(page.documents[0].item_count, 1);

    const search = await worker.fetch(new Request(`${ORIGIN}/api/documents?q=Cable`, {headers: as("user-1")}), env);
    assert.equal((await search.json()).documents.length, 1);
    const miss = await worker.fetch(new Request(`${ORIGIN}/api/documents?q=nothing`, {headers: as("user-1")}), env);
    assert.equal((await miss.json()).documents.length, 0);
  } finally {
    cleanup();
  }
});

test("one account can never read, list or delete another account's invoices", async () => {
  const {worker, cleanup} = await loadWorker();
  const env = {DB: fakeD1()};
  try {
    const created = await (await extract(worker, env, "owner-a", TEXT)).json();
    const id = created.document.id;

    const list = await worker.fetch(new Request(`${ORIGIN}/api/documents`, {headers: as("owner-b")}), env);
    assert.equal((await list.json()).documents.length, 0);

    const read = await worker.fetch(new Request(`${ORIGIN}/api/documents/${id}`, {headers: as("owner-b")}), env);
    assert.equal(read.status, 404);

    const remove = await worker.fetch(new Request(`${ORIGIN}/api/documents/${id}`, {method: "DELETE", headers: as("owner-b")}), env);
    assert.equal(remove.status, 404);

    const stillThere = await worker.fetch(new Request(`${ORIGIN}/api/documents/${id}`, {headers: as("owner-a")}), env);
    assert.equal(stillThere.status, 200);

    const csv = await worker.fetch(new Request(`${ORIGIN}/api/export.csv`, {headers: as("owner-b")}), env);
    const body = await csv.text();
    assert.equal(body.trim().split("\n").length, 1);
  } finally {
    cleanup();
  }
});

test("summary, pagination and CSV export reflect only that account", async () => {
  const {worker, cleanup} = await loadWorker();
  const env = {DB: fakeD1()};
  try {
    await extract(worker, env, "user-1", TEXT);
    await extract(worker, env, "user-1", TEXT2);
    await extract(worker, env, "user-2", TEXT);

    const summary = await (await worker.fetch(new Request(`${ORIGIN}/api/summary`, {headers: as("user-1")}), env)).json();
    assert.deepEqual(summary.totals, [{currency: "INR", documents: 2, total_cents: 27100}]);
    assert.equal(summary.months[0].month, "2026-12");

    const pageOne = await (await worker.fetch(new Request(`${ORIGIN}/api/documents?limit=1`, {headers: as("user-1")}), env)).json();
    assert.equal(pageOne.documents.length, 1);
    assert.ok(pageOne.nextCursor);
    const pageTwo = await (await worker.fetch(new Request(`${ORIGIN}/api/documents?limit=1&cursor=${encodeURIComponent(pageOne.nextCursor)}`, {headers: as("user-1")}), env)).json();
    assert.equal(pageTwo.documents.length, 1);
    assert.notEqual(pageTwo.documents[0].id, pageOne.documents[0].id);

    const csv = await (await worker.fetch(new Request(`${ORIGIN}/api/export.csv`, {headers: as("user-1")}), env)).text();
    const lines = csv.trim().split("\n");
    assert.equal(lines[0].split(",")[0], "id");
    assert.equal(lines.length, 3);
    assert.ok(lines.slice(1).every(line => line.includes("INV-20")));
  } finally {
    cleanup();
  }
});

test("rejects bad input with a clear message and the right status", async () => {
  const {worker, cleanup} = await loadWorker();
  const env = {DB: fakeD1()};
  try {
    const mismatch = await extract(worker, env, "user-1", TEXT.replace("241.00", "250.00"));
    assert.equal(mismatch.status, 400);
    assert.match((await mismatch.json()).error, /does not match/);

    const wrongType = await worker.fetch(new Request(`${ORIGIN}/api/extract`, {
      method: "POST", headers: {"oai-authenticated-user-id": "user-1", "Content-Type": "text/plain"}, body: "{}"
    }), env);
    assert.equal(wrongType.status, 415);

    const tooBig = await worker.fetch(new Request(`${ORIGIN}/api/extract`, {
      method: "POST", headers: as("user-1"), body: JSON.stringify({text: "x".repeat(30000)})
    }), env);
    assert.equal(tooBig.status, 413);

    const badJson = await worker.fetch(new Request(`${ORIGIN}/api/extract`, {
      method: "POST", headers: as("user-1"), body: "{"
    }), env);
    assert.equal(badJson.status, 400);
  } finally {
    cleanup();
  }
});

test("rate limits a single account but not others", async () => {
  const {worker, cleanup} = await loadWorker();
  const env = {DB: fakeD1()};
  try {
    let last = 0;
    for (let i = 0; i < 125; i += 1) {
      last = (await worker.fetch(new Request(`${ORIGIN}/api/documents`, {headers: as("noisy")}), env)).status;
    }
    assert.equal(last, 429);
    const other = await worker.fetch(new Request(`${ORIGIN}/api/documents`, {headers: as("quiet")}), env);
    assert.equal(other.status, 200);
  } finally {
    cleanup();
  }
});
