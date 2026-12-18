import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fakeD1} from "./d1.mjs";
import {signSession} from "../hosting/auth.mjs";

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

const TEST_SECRET = "local-test-secret";
const emailFor = owner => `${owner}@example.test`;
const envFor = (env, owner) => ({...env, SESSION_SECRET: TEST_SECRET, ALLOWED_EMAIL: emailFor(owner)});

async function as(owner, contentType = "application/json") {
  const token = await signSession(TEST_SECRET, {email: emailFor(owner), exp: 4102444800});
  return {Cookie: `app_session=${token}`, "Content-Type": contentType};
}

async function extract(worker, env, owner, text) {
  return worker.fetch(new Request(`${ORIGIN}/api/extract`, {
    method: "POST", headers: await as(owner), body: JSON.stringify({text})
  }), envFor(env, owner));
}

test("session, health and static assets", async () => {
  const {worker, cleanup} = await loadWorker();
  const env = {DB: fakeD1()};
  try {
    const links = {loginUrl: "/auth/login", logoutUrl: "/auth/logout"};
    const anonymous = await worker.fetch(new Request(`${ORIGIN}/api/session`), env);
    assert.deepEqual(await anonymous.json(), {signedIn: false, authMode: "none", email: null, ...links});
    const signed = await worker.fetch(new Request(`${ORIGIN}/api/session`, {headers: await as("user-1")}), envFor(env, "user-1"));
    assert.deepEqual(await signed.json(), {signedIn: true, authMode: "google", email: emailFor("user-1"), ...links});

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

test("the fixed Worker ignores forwarded identity unless a valid Google cookie exists", async () => {
  const {worker, cleanup} = await loadWorker();
  const env = envFor({DB: fakeD1()}, "user-1");
  try {
    // Only synthetic data in the in-process test; never aimed at production.
    for (const name of ["oai-authenticated-user-id", "cf-access-authenticated-user-email"]) {
      const headers = {[name]: emailFor("user-1")};
      const response = await worker.fetch(new Request(`${ORIGIN}/api/documents`, {headers}), env);
      assert.equal(response.status, 401);
      const session = await worker.fetch(new Request(`${ORIGIN}/api/session`, {headers}), env);
      assert.equal((await session.json()).signedIn, false);
      const signed = await worker.fetch(new Request(`${ORIGIN}/api/session`, {
        headers: {...headers, ...await as("user-1")}
      }), env);
      assert.equal((await signed.json()).authMode, "google");
    }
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

    const list = await worker.fetch(new Request(`${ORIGIN}/api/documents`, {headers: await as("user-1")}), envFor(env, "user-1"));
    const page = await list.json();
    assert.equal(page.documents.length, 1);
    assert.equal(page.documents[0].item_count, 1);

    const search = await worker.fetch(new Request(`${ORIGIN}/api/documents?q=Cable`, {headers: await as("user-1")}), envFor(env, "user-1"));
    assert.equal((await search.json()).documents.length, 1);
    const miss = await worker.fetch(new Request(`${ORIGIN}/api/documents?q=nothing`, {headers: await as("user-1")}), envFor(env, "user-1"));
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

    const list = await worker.fetch(new Request(`${ORIGIN}/api/documents`, {headers: await as("owner-b")}), envFor(env, "owner-b"));
    assert.equal((await list.json()).documents.length, 0);

    const read = await worker.fetch(new Request(`${ORIGIN}/api/documents/${id}`, {headers: await as("owner-b")}), envFor(env, "owner-b"));
    assert.equal(read.status, 404);

    const remove = await worker.fetch(new Request(`${ORIGIN}/api/documents/${id}`, {method: "DELETE", headers: await as("owner-b")}), envFor(env, "owner-b"));
    assert.equal(remove.status, 404);

    const stillThere = await worker.fetch(new Request(`${ORIGIN}/api/documents/${id}`, {headers: await as("owner-a")}), envFor(env, "owner-a"));
    assert.equal(stillThere.status, 200);

    const csv = await worker.fetch(new Request(`${ORIGIN}/api/export.csv`, {headers: await as("owner-b")}), envFor(env, "owner-b"));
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

    const summary = await (await worker.fetch(new Request(`${ORIGIN}/api/summary`, {headers: await as("user-1")}), envFor(env, "user-1"))).json();
    assert.deepEqual(summary.totals, [{currency: "INR", documents: 2, total_cents: 27100}]);
    assert.equal(summary.months[0].month, "2026-12");

    const pageOne = await (await worker.fetch(new Request(`${ORIGIN}/api/documents?limit=1`, {headers: await as("user-1")}), envFor(env, "user-1"))).json();
    assert.equal(pageOne.documents.length, 1);
    assert.ok(pageOne.nextCursor);
    const pageTwo = await (await worker.fetch(new Request(`${ORIGIN}/api/documents?limit=1&cursor=${encodeURIComponent(pageOne.nextCursor)}`, {headers: await as("user-1")}), envFor(env, "user-1"))).json();
    assert.equal(pageTwo.documents.length, 1);
    assert.notEqual(pageTwo.documents[0].id, pageOne.documents[0].id);

    const csv = await (await worker.fetch(new Request(`${ORIGIN}/api/export.csv`, {headers: await as("user-1")}), envFor(env, "user-1"))).text();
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
      method: "POST", headers: await as("user-1", "text/plain"), body: "{}"
    }), envFor(env, "user-1"));
    assert.equal(wrongType.status, 415);

    const tooBig = await worker.fetch(new Request(`${ORIGIN}/api/extract`, {
      method: "POST", headers: await as("user-1"), body: JSON.stringify({text: "x".repeat(30000)})
    }), envFor(env, "user-1"));
    assert.equal(tooBig.status, 413);

    const badJson = await worker.fetch(new Request(`${ORIGIN}/api/extract`, {
      method: "POST", headers: await as("user-1"), body: "{"
    }), envFor(env, "user-1"));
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
      last = (await worker.fetch(new Request(`${ORIGIN}/api/documents`, {headers: await as("noisy")}), envFor(env, "noisy"))).status;
    }
    assert.equal(last, 429);
    const other = await worker.fetch(new Request(`${ORIGIN}/api/documents`, {headers: await as("quiet")}), envFor(env, "quiet"));
    assert.equal(other.status, 200);
  } finally {
    cleanup();
  }
});

test("a signed Google session cookie is the owner, and only for the owner address", async () => {
  const {worker, cleanup} = await loadWorker();
  const env = {DB: fakeD1(), SESSION_SECRET: "test-secret"};
  const future = Math.floor(Date.now() / 1000) + 3600;
  try {
    const mine = await signSession("test-secret", {email: "pbalachandra002@gmail.com", exp: future});
    const session = await worker.fetch(new Request(`${ORIGIN}/api/session`, {
      headers: {cookie: `app_session=${mine}`}
    }), env);
    assert.deepEqual(await session.json(), {
      signedIn: true, authMode: "google", email: "pbalachandra002@gmail.com",
      loginUrl: "/auth/login", logoutUrl: "/auth/logout"
    });
    const created = await worker.fetch(new Request(`${ORIGIN}/api/extract`, {
      method: "POST",
      headers: {cookie: `app_session=${mine}`, "Content-Type": "application/json"},
      body: JSON.stringify({text: TEXT})
    }), env);
    assert.equal(created.status, 201);

    const other = await signSession("test-secret", {email: "someone@example.com", exp: future});
    const refused = await worker.fetch(new Request(`${ORIGIN}/api/documents`, {
      headers: {cookie: `app_session=${other}`}
    }), env);
    assert.equal(refused.status, 401);

    const tampered = mine.slice(0, -3) + "abc";
    const bad = await worker.fetch(new Request(`${ORIGIN}/api/session`, {
      headers: {cookie: `app_session=${tampered}`}
    }), env);
    assert.equal((await bad.json()).signedIn, false);

    const expired = await signSession("test-secret", {email: "pbalachandra002@gmail.com", exp: future - 7200});
    const stale = await worker.fetch(new Request(`${ORIGIN}/api/session`, {
      headers: {cookie: `app_session=${expired}`}
    }), env);
    assert.equal((await stale.json()).signedIn, false);
  } finally {
    cleanup();
  }
});

test("the sign-in routes exist and refuse a callback without a matching state", async () => {
  const {worker, cleanup} = await loadWorker();
  const env = {DB: fakeD1(), SESSION_SECRET: "s", GOOGLE_CLIENT_ID: "client-1", GOOGLE_CLIENT_SECRET: "shh"};
  try {
    const login = await worker.fetch(new Request(`${ORIGIN}/auth/login`), env);
    assert.equal(login.status, 302);
    const location = new URL(login.headers.get("location"));
    assert.equal(location.hostname, "accounts.google.com");
    assert.equal(location.searchParams.get("redirect_uri"), `${ORIGIN}/auth/callback`);
    assert.match(login.headers.get("set-cookie") || "", /app_state=/);

    const callback = await worker.fetch(new Request(`${ORIGIN}/auth/callback?code=x&state=y`), env);
    assert.equal(callback.status, 400);

    const logout = await worker.fetch(new Request(`${ORIGIN}/auth/logout`), env);
    assert.equal(logout.status, 302);
    assert.match(logout.headers.get("set-cookie") || "", /app_session=; Path=\/; Max-Age=0/);
  } finally {
    cleanup();
  }
});


test("D1 failure returns correlated 503, logs safely and appears in metrics", async () => {
  const {worker, cleanup} = await loadWorker();
  const lines = [];
  const saved = console.error;
  const requestId = "local-health-check";
  console.error = line => lines.push(JSON.parse(line));
  try {
    const DB = {prepare: () => { throw new Error("private connection detail"); }};
    const response = await worker.fetch(new Request(`${ORIGIN}/health`, {headers: {"X-Request-Id": requestId}}), {DB});
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("X-Request-Id"), requestId);
    assert.equal((await response.json()).db, false);
    assert.equal(lines.some(line => line.requestId === requestId && line.status === 503 && line.event === "request"), true);
    assert.doesNotMatch(JSON.stringify(lines), /private connection detail/);
    const metrics = await worker.fetch(new Request(`${ORIGIN}/metrics`), {DB});
    const body = await metrics.text();
    assert.match(body, /docuextract_requests_total\{route="route:GET \/health:503"\} 1/);
    assert.match(body, /docuextract_request_duration_milliseconds_count\{route="GET \/health"\} 1/);
  } finally {
    console.error = saved;
    cleanup();
  }
});
