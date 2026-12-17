#!/usr/bin/env python3
"""Notebook widget: static frontend and SQLite append-only sync API."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
import json, os, re, sqlite3, sys

ROOT = Path(__file__).resolve().parent
DB = Path(os.environ.get('NOTEBOOK_DB', ROOT / 'notebooks.sqlite3'))
LIMIT = 8 * 1024 * 1024
TOKEN = re.compile(r'[a-f0-9]{32}\Z')
OPID = re.compile(r'[a-f0-9]{32}\Z')

def connect():
    c = sqlite3.connect(DB, timeout=15)
    c.execute('PRAGMA busy_timeout=15000')
    return c

def init():
    with connect() as c:
        c.execute('PRAGMA journal_mode=WAL')
        c.executescript('''CREATE TABLE IF NOT EXISTS ops(
            seq INTEGER PRIMARY KEY, book TEXT NOT NULL, id TEXT NOT NULL,
            payload TEXT NOT NULL, UNIQUE(book,id));
            CREATE INDEX IF NOT EXISTS ops_book_seq ON ops(book,seq);''')

def valid(op):
    if not isinstance(op, dict) or not isinstance(op.get('id'), str) or not OPID.fullmatch(op['id']):
        return False
    kind = op.get('kind')
    if kind == 'delete':
        return isinstance(op.get('target'), str) and bool(OPID.fullmatch(op['target']))
    if kind != 'stroke' or type(op.get('page')) is not int or not 1 <= op['page'] <= 9007199254740991:
        return False
    color, width, points = op.get('color'), op.get('width'), op.get('points')
    return (isinstance(color, str) and bool(re.fullmatch(r'#[0-9a-fA-F]{6}', color))
            and type(width) in (float,int) and 1 <= width <= 35
            and isinstance(points, list) and 1 <= len(points) <= 6000
            and all(isinstance(p,list) and len(p)==3 and all(type(x) in (int,float) for x in p)
                    and 0 <= p[0] <= 700 and 0 <= p[1] <= 910 and 0.1 <= p[2] <= 1 for p in points)
            and type(op.get('marker')) is bool)

class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        # Avoid recording notebook access tokens in the application's access log.
        pass

    def send(self, status, body, mime, api=False):
        self.send_response(status)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store' if api else 'no-cache')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Security-Policy', "default-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'")
        self.end_headers()
        self.wfile.write(body)

    def reply(self, status, obj):
        self.send(status, json.dumps(obj, separators=(',', ':')).encode(), 'application/json', True)

    def do_GET(self):
        u = urlsplit(self.path)
        if u.path.startswith('/api/'):
            return self.sync(u)
        static = {'/':('index.html','text/html; charset=utf-8'), '/index.html':('index.html','text/html; charset=utf-8'),
                  '/style.css':('style.css','text/css; charset=utf-8'), '/app.js':('app.js','text/javascript; charset=utf-8'),
                  '/sw.js':('sw.js','text/javascript; charset=utf-8')}
        entry = static.get(u.path)
        if not entry and re.fullmatch(r'/n/[a-f0-9]{32}/?', u.path):
            entry = static['/']
        if not entry:
            return self.reply(404, {'error':'not found'})
        self.send(200, (ROOT / 'web' / entry[0]).read_bytes(), entry[1])

    def do_POST(self):
        self.sync(urlsplit(self.path), write=True)

    def sync(self, u, write=False):
        book = u.path.removeprefix('/api/')
        if not u.path.startswith('/api/') or not TOKEN.fullmatch(book):
            return self.reply(404, {'error':'not found'})
        try:
            after = int(parse_qs(u.query).get('after', ['0'])[0]); assert 0 <= after <= 2**63-1
            ops = []
            if write:
                if self.headers.get_content_type() != 'application/json':
                    return self.reply(415, {'error':'expected JSON'})
                size = int(self.headers.get('Content-Length','0'))
                if not 0 < size <= LIMIT:
                    return self.reply(413, {'error':'invalid size'})
                ops = json.loads(self.rfile.read(size))
                assert isinstance(ops,list) and len(ops) <= 24 and all(valid(o) for o in ops)
        except (ValueError, TypeError, AssertionError, RecursionError):
            return self.reply(400, {'error':'invalid request'})
        try:
            with connect() as c:
                if ops:
                    c.executemany('INSERT OR IGNORE INTO ops(book,id,payload) VALUES(?,?,?)',
                                  [(book, o['id'], json.dumps(o, separators=(',',':'))) for o in ops])
                rows = c.execute('SELECT seq,payload FROM ops WHERE book=? AND seq>? ORDER BY seq LIMIT 25', (book,after)).fetchall()
        except sqlite3.Error:
            return self.reply(503, {'error':'storage unavailable'})
        batch = rows[:24]
        self.reply(200, {'after':batch[-1][0] if batch else after,
                         'more':len(rows)>24, 'ops':[json.loads(p) for _,p in batch]})

if __name__ == '__main__':
    init()
    host = os.environ.get('HOST', '127.0.0.1')
    port = int(os.environ.get('PORT', sys.argv[1] if len(sys.argv)>1 else '8000'))
    print(f'Notebook listening on {host}:{port}', flush=True)
    ThreadingHTTPServer((host,port), Handler).serve_forever()
