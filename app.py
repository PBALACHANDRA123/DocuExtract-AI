"""HTTP interface and persistent run history for the portfolio demo."""
import json, hmac
import os
from pathlib import Path
import sqlite3
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer as BaseServer

class ThreadingHTTPServer(BaseServer):
    request_queue_size = 64

from engine import evaluate

PUBLIC = Path(__file__).with_name("public")
DATABASE = os.environ.get("APP_DB", "runs.sqlite3")
ASSETS = {"/": ("index.html", "text/html"), "/style.css": ("style.css", "text/css"),
          "/ui.js": ("ui.js", "text/javascript"), "/sample.json": ("sample.json", "application/json")}

def database():
    connection = sqlite3.connect(DATABASE, timeout=5)
    connection.execute("CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY, result TEXT NOT NULL)")
    return connection

class Handler(BaseHTTPRequestHandler):
    def reply(self, status, body, media="application/json"):
        data = json.dumps(body, allow_nan=False).encode() if media == "application/json" else body
        self.send_response(status)
        self.send_header("Content-Type", media + "; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            self.reply(200, {"ok": True})
        elif self.path == "/sample.json":
            self.reply(200, json.loads((PUBLIC / "sample.json").read_text()))
        elif self.path in ASSETS:
            file, media = ASSETS[self.path]
            self.reply(200, (PUBLIC / file).read_bytes(), media)
        else:
            self.reply(404, {"error": "Unknown route"})

    def do_POST(self):
        if self.path != "/api/run":
            return self.reply(404, {"error": "Unknown route"})
        key = os.environ.get("RUN_TOKEN")
        if key and not hmac.compare_digest(self.headers.get("Authorization","").encode(),("Bearer "+key).encode()):
            return self.reply(401, {"error":"A valid run token is required"})
        if self.headers.get_content_type() != "application/json":
            return self.reply(415, {"error": "Use application/json"})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 65536:
                return self.reply(413, {"error": "Body must contain 1–65536 bytes"})
            self.connection.settimeout(5)
            payload = json.loads(self.rfile.read(size))
            result = evaluate(payload)
            encoded = json.dumps(result, allow_nan=False)
        except RecursionError:
            return self.reply(400, {"error": "Input nesting exceeds limit"})
        except (ValueError, KeyError, TypeError, OverflowError, TimeoutError) as error:
            return self.reply(400, {"error": str(error)})
        if os.environ.get("STORE_RESULTS","1") != "1":
            return self.reply(200, result)
        try:
            with closing(database()) as connection, connection:
                cursor = connection.execute("INSERT INTO runs(result) VALUES (?)", (encoded,))
                connection.execute("DELETE FROM runs WHERE id <= ?", (cursor.lastrowid - 100,))
        except sqlite3.Error:
            return self.reply(503, {"error": "Run history unavailable"})
        self.reply(200, result)

if __name__ == "__main__":
    ThreadingHTTPServer((os.environ.get("HOST", "127.0.0.1"), int(os.environ.get("PORT", "8000"))), Handler).serve_forever()
