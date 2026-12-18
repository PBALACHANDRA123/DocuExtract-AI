import page from './index.html';
import css from './style.css';
import client from './ui.client';
import {parseInvoice, InvoiceError, toCsv, formatCents} from './engine.mjs';
import {insertDocument, listDocuments, getDocument, deleteDocument, summarise, allDocuments, ensureSchema} from './store.mjs';
import {handleAuth, sessionOwner} from './auth.mjs';

const VERSION = '1.0.0';
const MAX_BODY = 24576;
const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'Cache-Control': 'no-store'
};
const assets = new Map([
  ['/', [page, 'text/html']],
  ['/app.js', [client, 'text/javascript']],
  ['/style.css', [css, 'text/css']]
]);
const hits = new Map();
const counters = new Map();
const durations = new Map();
const BUCKETS = [25, 50, 100, 250, 500, 1000, 2500];

const json = (value, status = 200) => Response.json(value, {status, headers: SECURITY});

function count(name) {
  counters.set(name, (counters.get(name) || 0) + 1);
}

function observe(route, ms) {
  const stats = durations.get(route) || {count: 0, sum: 0, buckets: BUCKETS.map(() => 0)};
  stats.count += 1;
  stats.sum += ms;
  BUCKETS.forEach((bound, i) => { if (ms <= bound) stats.buckets[i] += 1; });
  durations.set(route, stats);
}

function limited(key, limit, windowMs) {
  const now = Date.now();
  const entry = hits.get(key);
  if (!entry || now > entry.reset) {
    hits.set(key, {count: 1, reset: now + windowMs});
    return false;
  }
  entry.count += 1;
  return entry.count > limit;
}

function requestId(header) {
  const value = typeof header === 'string' ? header.trim() : '';
  return /^[A-Za-z0-9._:-]{8,128}$/.test(value) ? value : crypto.randomUUID();
}

function log(level, event, fields = {}) {
  const line = JSON.stringify({ts: new Date().toISOString(), service: 'docuextract', level, event, ...fields});
  (level === 'error' || level === 'warn' ? console.error : console.log)(line);
}

async function readJson(request, max = MAX_BODY) {
  const type = request.headers.get('content-type')?.split(';')[0];
  if (type !== 'application/json') throw Object.assign(new Error('Send JSON with Content-Type: application/json.'), {status: 415});
  const text = await request.text();
  if (!text) throw Object.assign(new Error('The request body is empty.'), {status: 400});
  if (text.length > max) throw Object.assign(new Error(`Requests are limited to ${Math.floor(max / 1024)} KiB.`), {status: 413});
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('The request body is not valid JSON.'), {status: 400});
  }
}

function statusFor(error) {
  if (error instanceof InvoiceError) return error.status || 400;
  if (Number.isInteger(error?.status)) return error.status;
  return 500;
}

function messageFor(error) {
  if (statusFor(error) >= 500) return 'Something went wrong on our side. Try again.';
  return error.message || 'Request failed.';
}

export default {
  async fetch(request, env) {
    const started = performance.now();
    const url = new URL(request.url);
    const path = url.pathname;
    const rid = requestId(request.headers.get('x-request-id'));
    const route = label(path, request.method);
    let status = 200;
    try {
      const isHead = request.method === 'HEAD';
      const response = await handle({request: isHead ? new Request(request, {method: 'GET'}) : request, env, url, path, rid});
      status = response.status;
      const headers = new Headers(response.headers);
      headers.set('X-Request-Id', rid);
      return new Response(isHead ? null : response.body, {status: response.status, headers});
    } catch (error) {
      status = statusFor(error);
      log(status >= 500 ? 'error' : 'warn', 'request_failed', {requestId: rid, route, status, failure: error instanceof InvoiceError ? 'invalid_invoice' : status >= 500 ? 'internal' : 'invalid_request'});
      return new Response(JSON.stringify({error: messageFor(error), requestId: rid}), {
        status,
        headers: {...SECURITY, 'Content-Type': 'application/json; charset=utf-8', 'X-Request-Id': rid}
      });
    } finally {
      const ms = Math.round((performance.now() - started) * 100) / 100;
      count(`route:${route}:${status}`);
      count('requests');
      observe(route, ms);
      if (ms > 1000) count('slow_requests');
      log(status >= 500 ? 'error' : 'info', 'request', {requestId: rid, method: request.method, route, status, durationMs: ms});
    }
  }
};

function label(path, method) {
  if (path === '/health') return 'GET /health';
  if (path === '/metrics') return 'GET /metrics';
  if (assets.has(path)) return 'GET asset';
  if (path === '/auth/login') return 'GET /auth/login';
  if (path === '/auth/callback') return 'GET /auth/callback';
  if (path === '/auth/logout') return 'GET /auth/logout';
  if (path === '/api/session') return 'GET /api/session';
  if (path === '/api/extract') return 'POST /api/extract';
  if (path === '/api/documents') return 'GET /api/documents';
  if (path === '/api/summary') return 'GET /api/summary';
  if (path === '/api/export.csv') return 'GET /api/export.csv';
  if (/^\/api\/documents\/[\w-]+$/.test(path)) return `${method === 'GET' || method === 'DELETE' ? method : 'OTHER'} /api/documents/:id`;
  return 'unmatched';
}

async function handle({request, env, url, path, rid}) {
  const authResponse = await handleAuth({request, env, url, path});
  if (authResponse) return authResponse;

  if (request.method === 'GET' && assets.has(path)) {
    const [body, type] = assets.get(path);
    return new Response(body, {headers: {...SECURITY, 'Content-Type': `${type}; charset=utf-8`}});
  }

  if (request.method === 'GET' && path === '/health') {
    let db = true;
    let latency = 0;
    const started = performance.now();
    try {
      db = (await env.DB.prepare('SELECT 1 AS ok').first())?.ok === 1;
    } catch {
      db = false;
    }
    latency = Math.round((performance.now() - started) * 100) / 100;
    return json({ok: db, service: 'docuextract', version: VERSION, db, dbLatencyMs: latency, signedInSupported: true}, db ? 200 : 503);
  }

  if (request.method === 'GET' && path === '/metrics') {
    const lines = ['# TYPE docuextract_requests_total counter'];
    for (const [key, value] of counters) lines.push(`docuextract_requests_total{route="${key}"} ${value}`);
    lines.push('# TYPE docuextract_request_duration_milliseconds histogram');
    for (const [route, stats] of durations) {
      const name = 'docuextract_request_duration_milliseconds';
      BUCKETS.forEach((bound, i) => lines.push(`${name}_bucket{route="${route}",le="${bound}"} ${stats.buckets[i]}`));
      lines.push(`${name}_bucket{route="${route}",le="+Inf"} ${stats.count}`,
        `${name}_sum{route="${route}"} ${stats.sum.toFixed(2)}`,
        `${name}_count{route="${route}"} ${stats.count}`);
    }
    lines.push('# TYPE docuextract_uptime_seconds gauge', `docuextract_uptime_seconds ${Math.round(performance.now() / 1000)}`);
    return new Response(lines.join('\n') + '\n', {headers: {...SECURITY, 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8'}});
  }

  if (!path.startsWith('/api/')) return json({error: 'Unknown route.', requestId: rid}, 404);

  const owner = await sessionOwner(request, env);
  if (path === '/api/session' && request.method === 'GET') {
    return json({
      signedIn: Boolean(owner),
      authMode: owner ? 'google' : 'none',
      email: owner,
      loginUrl: '/auth/login',
      logoutUrl: '/auth/logout'
    });
  }
  if (!owner) {
    count('unauthenticated');
    return json({error: 'Sign in to use DocuExtract.', requestId: rid}, 401);
  }
  if (limited(`owner:${owner}`, 120, 60000)) {
    count('rate_limited');
    return json({error: 'That is a lot of requests. Give it a minute.', requestId: rid}, 429);
  }

  if (path === '/api/extract' && request.method === 'POST') {
    const body = await readJson(request);
    const document = parseInvoice(body?.text);
    const source = String(body.text).trim();
    const hash = await sha256(source);
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const {document: stored, duplicate} = await insertDocument(env.DB, owner, document, hash, id, createdAt);
    count(duplicate ? 'extract_duplicate' : 'extract_created');
    return json({document: stored, duplicate}, duplicate ? 200 : 201);
  }

  if (path === '/api/documents' && request.method === 'GET') {
    const page = await listDocuments(env.DB, owner, {
      query: (url.searchParams.get('q') || '').trim().slice(0, 80),
      cursor: url.searchParams.get('cursor') || null,
      limit: url.searchParams.get('limit') || undefined
    });
    return json(page);
  }

  if (path === '/api/summary' && request.method === 'GET') return json(await summarise(env.DB, owner));

  if (path === '/api/export.csv' && request.method === 'GET') {
    const documents = await allDocuments(env.DB, owner);
    const body = toCsv(documents.map(d => ({...d, total_cents: d.total_cents})));
    count('export_csv');
    return new Response(body, {
      headers: {...SECURITY, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="docuextract-invoices.csv"'}
    });
  }

  const match = /^\/api\/documents\/([\w-]+)$/.exec(path);
  if (match) {
    const id = match[1];
    if (request.method === 'GET') {
      const document = await getDocument(env.DB, owner, id);
      if (!document) return json({error: 'That invoice is not in your account.', requestId: rid}, 404);
      return json({document, total: formatCents(document.total_cents, document.currency)});
    }
    if (request.method === 'DELETE') {
      const deleted = await deleteDocument(env.DB, owner, id);
      count(deleted ? 'document_deleted' : 'document_delete_missing');
      if (!deleted) return json({error: 'That invoice is not in your account.', requestId: rid}, 404);
      return json({deleted: true});
    }
    return json({error: 'Method not allowed.', requestId: rid}, 405);
  }

  return json({error: 'Unknown route.', requestId: rid}, 404);
}

async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export {ensureSchema};
