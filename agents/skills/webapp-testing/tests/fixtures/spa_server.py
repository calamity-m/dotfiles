#!/usr/bin/env python3
"""Deterministic local browser-test fixture; no external network dependencies."""
import argparse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import socket


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(Path(__file__).resolve().parent), **kwargs)

    def do_GET(self):
        if self.path == "/broken":
            self.connection.shutdown(socket.SHUT_RDWR)
            self.connection.close()
        elif self.path == "/api/error":
            self.send_error(500, "Fixture HTTP error")
        else:
            if self.path.split("?")[0] in ("/", "/next"):
                self.path = "/app.html"
            super().do_GET()

    def log_message(self, _format, *_args):
        pass


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", required=True, type=int)
    args = parser.parse_args()
    ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()
