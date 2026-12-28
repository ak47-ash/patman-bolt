"""Static server for the Patman single-page app.

Writes /app/env.js at startup from the deployed environment values (public
anon key only) and serves the built Vite bundle with SPA route fallback.
"""

import http.server
import json
import os
import posixpath
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PORT = int(os.environ.get("PORT", "3000"))


def write_runtime_env():
    url = (
        os.environ.get("VITE_SUPABASE_URL") or os.environ.get("SUPABASE_URL") or ""
    ).strip()
    key = (
        os.environ.get("VITE_SUPABASE_ANON_KEY")
        or os.environ.get("SUPABASE_ANON_KEY")
        or ""
    ).strip()
    payload = {"supabaseUrl": url, "supabaseAnonKey": key}
    (ROOT / "env.js").write_text(
        "window.__APP_ENV__ = " + json.dumps(payload) + ";\n", encoding="utf-8"
    )


class SpaHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        path = urllib.parse.urlparse(self.path).path
        if path in ("/", "/index.html", "/env.js"):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        path = urllib.parse.urlparse(self.path).path
        target = ROOT / path.lstrip("/")
        base = posixpath.basename(path)
        if path != "/" and "." not in base and not target.is_file():
            self.path = "/index.html"
        return super().do_GET()

    def do_HEAD(self):
        return self.do_GET()


class Server(http.server.ThreadingHTTPServer):
    allow_reuse_address = True


if __name__ == "__main__":
    write_runtime_env()
    with Server(("0.0.0.0", PORT), SpaHandler) as httpd:
        print(f"Patman serving on 0.0.0.0:{PORT}", flush=True)
        httpd.serve_forever()
