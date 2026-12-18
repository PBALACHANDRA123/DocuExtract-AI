// D1 persistence for extracted invoices.
//
// Every statement is scoped by owner_id. There is no query in this module that
// can read or write another user's rows: the owner always comes from the
// authenticated platform identity, never from the request body.

const PAGE = 25;

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS documents (
     id TEXT PRIMARY KEY,
     owner_id TEXT NOT NULL,
     invoice TEXT NOT NULL,
     date TEXT NOT NULL,
     currency TEXT NOT NULL,
     vendor TEXT NOT NULL DEFAULT '',
     reference TEXT NOT NULL DEFAULT '',
     items TEXT NOT NULL,
     subtotal_cents INTEGER NOT NULL,
     total_cents INTEGER NOT NULL,
     source_hash TEXT NOT NULL,
     created_at TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS documents_owner_created ON documents(owner_id, created_at DESC)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS documents_owner_hash ON documents(owner_id, source_hash)`
];

const ready = new WeakMap();

export function ensureSchema(db) {
  if (!db) return Promise.reject(new Error("DB binding is not configured."));
  let pending = ready.get(db);
  if (pending) return pending;
  pending = (async () => {
    for (const statement of SCHEMA) await db.prepare(statement).run();
  })();
  ready.set(db, pending);
  pending.catch(() => ready.delete(db));
  return pending;
}

function rowToDocument(row) {
  if (!row) return null;
  return {
    id: row.id,
    invoice: row.invoice,
    date: row.date,
    currency: row.currency,
    vendor: row.vendor,
    reference: row.reference,
    items: JSON.parse(row.items),
    subtotal_cents: row.subtotal_cents,
    total_cents: row.total_cents,
    created_at: row.created_at
  };
}

export async function insertDocument(db, ownerId, document, sourceHash, id, createdAt) {
  await ensureSchema(db);
  await db.prepare(
    `INSERT INTO documents(id, owner_id, invoice, date, currency, vendor, reference, items, subtotal_cents, total_cents, source_hash, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(owner_id, source_hash) DO NOTHING`
  ).bind(
    id, ownerId, document.invoice, document.date, document.currency, document.vendor, document.reference,
    JSON.stringify(document.items), document.subtotal_cents, document.total_cents, sourceHash, createdAt
  ).run();
  const row = await db.prepare("SELECT * FROM documents WHERE owner_id=? AND source_hash=?").bind(ownerId, sourceHash).first();
  return {document: rowToDocument(row), duplicate: row?.id !== id};
}

export async function listDocuments(db, ownerId, {query = "", cursor = null, limit = PAGE} = {}) {
  await ensureSchema(db);
  const size = Math.min(Math.max(Number(limit) || PAGE, 1), 100);
  const clauses = ["owner_id = ?"];
  const args = [ownerId];
  if (query) {
    clauses.push("(invoice LIKE ? OR vendor LIKE ? OR reference LIKE ?)");
    const like = `%${query}%`;
    args.push(like, like, like);
  }
  if (cursor) {
    // Keyset pagination with a tiebreaker: two invoices saved in the same
    // millisecond must still page correctly.
    const [cursorTime, cursorId] = String(cursor).split("|");
    clauses.push("(created_at < ? OR (created_at = ? AND id < ?))");
    args.push(cursorTime, cursorTime, cursorId || "");
  }
  const rows = await db.prepare(
    `SELECT id, invoice, date, currency, vendor, reference, total_cents, created_at, items
       FROM documents WHERE ${clauses.join(" AND ")}
      ORDER BY created_at DESC, id DESC LIMIT ?`
  ).bind(...args, size + 1).all();
  const results = rows?.results || [];
  const page = results.slice(0, size);
  return {
    documents: page.map(row => ({
      id: row.id,
      invoice: row.invoice,
      date: row.date,
      currency: row.currency,
      vendor: row.vendor,
      reference: row.reference,
      total_cents: row.total_cents,
      item_count: Array.isArray(JSON.parse(row.items)) ? JSON.parse(row.items).length : 0,
      created_at: row.created_at
    })),
    nextCursor: results.length > size ? `${page[page.length - 1].created_at}|${page[page.length - 1].id}` : null
  };
}

export async function getDocument(db, ownerId, id) {
  await ensureSchema(db);
  const row = await db.prepare("SELECT * FROM documents WHERE owner_id=? AND id=?").bind(ownerId, id).first();
  return rowToDocument(row);
}

export async function deleteDocument(db, ownerId, id) {
  await ensureSchema(db);
  const result = await db.prepare("DELETE FROM documents WHERE owner_id=? AND id=?").bind(ownerId, id).run();
  return Number(result?.meta?.changes ?? result?.changes ?? 0) > 0;
}

export async function summarise(db, ownerId) {
  await ensureSchema(db);
  const totals = await db.prepare(
    "SELECT currency, COUNT(*) AS documents, SUM(total_cents) AS total_cents FROM documents WHERE owner_id=? GROUP BY currency ORDER BY currency"
  ).bind(ownerId).all();
  const months = await db.prepare(
    "SELECT substr(date,1,7) AS month, currency, COUNT(*) AS documents, SUM(total_cents) AS total_cents FROM documents WHERE owner_id=? GROUP BY month, currency ORDER BY month DESC LIMIT 12"
  ).bind(ownerId).all();
  return {
    totals: (totals?.results || []).map(row => ({currency: row.currency, documents: Number(row.documents), total_cents: Number(row.total_cents)})),
    months: (months?.results || []).map(row => ({month: row.month, currency: row.currency, documents: Number(row.documents), total_cents: Number(row.total_cents)}))
  };
}

export async function allDocuments(db, ownerId, limit = 5000) {
  await ensureSchema(db);
  const rows = await db.prepare(
    "SELECT * FROM documents WHERE owner_id=? ORDER BY created_at DESC, id DESC LIMIT ?"
  ).bind(ownerId, Math.min(Math.max(Number(limit) || 5000, 1), 5000)).all();
  return (rows?.results || []).map(rowToDocument);
}
