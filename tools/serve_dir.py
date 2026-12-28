"""Local COOP/COEP static server with Range support, keep-alive. usage: serve_dir.py <dir> <port> [map prefix=dir ...]
A mapping "data/=C:/x/pieces/data" serves that URL prefix from another folder."""
import http.server, os, sys, re, mimetypes, socketserver
root = os.path.abspath(sys.argv[1]); port = int(sys.argv[2])
maps = [a.split('=', 1) for a in sys.argv[3:]]
LOG = os.environ.get('SERVE_LOG')
MBPS = float(os.environ.get('THROTTLE_MBPS') or 0); LAT = float(os.environ.get('LATENCY_MS') or 0) / 1000   # simulate a slower connection for /data/ (a per-connection rate and a delay per request)
R2 = os.environ.get('R2_DIR') or os.path.join(os.path.dirname(root), 'r2')   # the fake cloud of the cloud-save test: PUT/GET /r2/save and /r2/meta
mimetypes.add_type('text/javascript', '.js'); mimetypes.add_type('application/wasm', '.wasm')
class H(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def log_message(self, *a): pass
    def path_of(self):
        p = self.path.split('?')[0].lstrip('/')
        from urllib.parse import unquote
        p = unquote(p)
        if p.startswith('r2/'): return os.path.join(R2, p[3:])
        for pre, d in maps:
            if p.startswith(pre): return os.path.join(d, p[len(pre):])
        return os.path.join(root, p or 'index.html')
    def do_POST(self):
        # ?record=1: the game posts its boot plan (read order of its data blocks) to __bootplan; kept in BOOTPLAN_OUT
        n = int(self.headers.get('Content-Length') or 0); body = self.rfile.read(n)
        if self.path.split('?')[0].endswith('__bootplan') and os.environ.get('BOOTPLAN_OUT'):
            open(os.environ['BOOTPLAN_OUT'], 'wb').write(body)
        self.send_response(200); self.send_header('Content-Length', '0'); self.end_headers()
    def do_PUT(self):
        n = int(self.headers.get('Content-Length') or 0); body = self.rfile.read(n)
        if self.path.split('?')[0] in ('/r2/save', '/r2/meta'):
            os.makedirs(R2, exist_ok=True); open(self.path_of(), 'wb').write(body)
        self.send_response(200); self.send_header('Content-Length', '0'); self.end_headers()
    def do_GET(self): self.send(True)
    def do_HEAD(self): self.send(False)
    def send(self, body):
        if LOG and '/data/' in self.path or LOG and self.path.startswith('/data/'): open(LOG,'a').write(f'{__import__("time").time():.2f} {self.path} {self.headers.get("Range","")}\n')
        f = os.path.normpath(self.path_of())
        if os.path.isdir(f): f = os.path.join(f, 'index.html')
        if not os.path.isfile(f):
            self.send_response(404); self.send_header('Content-Length', '0'); self.end_headers(); return
        size = os.path.getsize(f); a, b, code = 0, size - 1, 200
        m = re.match(r'bytes=(\d*)-(\d*)', self.headers.get('Range', ''))
        if m and (m.group(1) or m.group(2)):
            if m.group(1): a = int(m.group(1)); b = int(m.group(2)) if m.group(2) else size - 1
            else: a = max(0, size - int(m.group(2)))
            b = min(b, size - 1); code = 206
        ct = mimetypes.guess_type(f)[0] or 'application/octet-stream'
        self.send_response(code)
        for k, v in (('Content-Type', ct), ('Content-Length', str(b - a + 1)), ('Accept-Ranges', 'bytes'), ('Cache-Control', 'no-store'),
                     ('Cross-Origin-Opener-Policy', 'same-origin'), ('Cross-Origin-Embedder-Policy', 'require-corp'), ('Cross-Origin-Resource-Policy', 'same-origin')):
            self.send_header(k, v)
        if code == 206: self.send_header('Content-Range', f'bytes {a}-{b}/{size}')
        self.end_headers()
        if body and LAT and '/data/' in self.path: __import__('time').sleep(LAT)
        if body:
            try:
                with open(f, 'rb') as fh:
                    fh.seek(a); left = b - a + 1
                    while left > 0:
                        c = fh.read(min(1 << 20, left))
                        if not c: break
                        self.wfile.write(c); left -= len(c)
                        if MBPS and '/data/' in self.path: __import__('time').sleep(len(c) / (MBPS * 1048576))
            except (ConnectionError, OSError): pass
class S(socketserver.ThreadingMixIn, http.server.HTTPServer): daemon_threads = True
S(('127.0.0.1', port), H).serve_forever()
