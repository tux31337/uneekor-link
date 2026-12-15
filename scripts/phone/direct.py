"""One AWS-hosted phone session. Approval is possible only over the SSH control pipe."""

import http.client
import ipaddress
import json
import os
import secrets
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path


COOKIE = "__Host-link-direct"
ASSETS = {
    "/": ("phone.html", "text/html"), "/page.js": ("phone.js", "text/javascript"),
    "/common.js": ("common.js", "text/javascript"), "/style.css": ("style.css", "text/css"),
}


class Refused(Exception):
    def __init__(self, status=403, **details):
        self.status = status
        self.details = details


def require(ok, status=403):
    if not ok:
        raise Refused(status)


def link_api(peer, credentials):
    def request(path, body=None):
        conn = http.client.HTTPConnection("127.0.0.1", 8787, timeout=5)
        try:
            headers = {"Authorization": "Bearer " + credentials["TEST_ACCESS_TOKEN"],
                       "Client-Id": credentials["TEST_CLIENT_ID"], "X-Forwarded-For": peer,
                       "Content-Type": "application/json"}
            conn.request("POST" if body else "GET", "/v1/" + path,
                         json.dumps(body) if body else None, headers)
            response = conn.getresponse()
            payload = json.load(response)
            if response.status == 409 and payload.get("error") == "device_offline":
                raise Refused(409, offline=True)
            require(response.status != 429, 429)
            require(200 <= response.status < 300, 502)
            return payload
        finally:
            conn.close()
    return request


class Session:
    def __init__(self, host, peer, device, lifetime, request, clock=time.monotonic):
        self.host = str(ipaddress.IPv4Address(host))
        self.peer = str(ipaddress.IPv4Address(peer))
        self.device = str(uuid.UUID(device))
        self.request = request
        self.clock = clock
        self.deadline = clock() + min(lifetime, 480)
        self.expiry = min(self.deadline, clock() + 120)
        self.invite = secrets.token_urlsafe(32)
        self.code = self.secret = self.key = self.command = None
        self.retry = False
        self.target()

    def valid(self):
        require(self.clock() < self.expiry)

    def target(self):
        snapshot = self.request("devices")
        device = next((d for d in snapshot["devices"]
                       if d["id"] == self.device and d["mode"] == "launcher"), None)
        require(device, 410)
        return device["online"]

    def approve(self, code):
        self.valid()
        require(self.code and self.code == code)
        self.code = None
        self.expiry = self.deadline
        self.key = str(uuid.uuid4())

    def public_command(self, command):
        require(command["device_id"] == self.device and command["action"] == "launcher.open", 502)
        return {k: command[k] for k in ("id", "state", "outcome", "observed_at_ms", "updated_at_ms")}

    def post(self, path, data, cookies):
        self.valid()
        if path == "/exchange":
            require(self.invite and data == {"invite": self.invite})
            self.invite = None
            self.code = str(100000 + secrets.randbelow(900000))
            self.secret = secrets.token_urlsafe(32)
            return {"code": self.code}
        require(self.secret and COOKIE + "=" + self.secret in [c.strip() for c in cookies.split(";")])
        if path == "/status" and data == {}:
            if self.code:
                return {"code": self.code}
            online = self.target()
            if self.command and self.command["state"] in ("accepted", "delivered", "running", "unknown"):
                ident = self.command["id"]
                fresh = self.request("commands/" + str(uuid.UUID(ident)))
                require(fresh["id"] == ident, 502)
                self.command = self.public_command(fresh)
            self.valid()
            return {"online": online, "key": self.key, "retry": self.retry, "command": self.command}
        require(self.key and path == "/open" and data == {"key": self.key}, 400)
        # An uncertain POST retains the same request key until Link returns its command.
        self.retry = True
        try:
            command = self.request("commands", {"action": "launcher.open", "args": {},
                                               "device_id": self.device, "request_key": self.key})
        except Refused as failure:
            self.retry = not failure.details.get("offline")
            raise
        self.valid()
        self.command = self.public_command(command)
        self.retry = False
        self.key = str(uuid.uuid4())
        return {"command": self.command}


class Phone(BaseHTTPRequestHandler):
    timeout = 5

    def log_message(self, *args):
        pass

    def reply(self, status, data, mime="application/json", cookie=None):
        body = data if isinstance(data, bytes) else json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; "
                         "base-uri 'none'; form-action 'none'; object-src 'none'")
        if cookie:
            self.send_header("Set-Cookie", f"{COOKIE}={cookie}; Secure; HttpOnly; Path=/; SameSite=Strict; Max-Age=480")
        self.end_headers()
        self.wfile.write(body)

    def handle_request(self):
        s = self.server.session
        try:
            if self.command == "POST":
                length = self.headers.get("Content-Length", "")
                require(length.isdigit() and 0 < int(length) <= 512 and "Transfer-Encoding" not in self.headers, 413)
                payload = self.rfile.read(int(length))
            s.valid()
            for name, value in (("Host", s.host), ("X-Forwarded-For", s.peer), ("X-Forwarded-Proto", "https")):
                require(self.headers.get_all(name) == [value])
            if self.command == "GET":
                require(self.path in ASSETS, 404)
                name, mime = ASSETS[self.path]
                return self.reply(200, Path(__file__).with_name(name).read_bytes(), mime)
            require(self.headers.get_all("Origin") == ["https://" + s.host])
            require(self.headers.get("Sec-Fetch-Site", "same-origin") == "same-origin")
            require(self.headers.get("Content-Type") == "application/json", 415)
            try:
                data = json.loads(payload)
            except ValueError:
                raise Refused(400)
            result = s.post(self.path, data, self.headers.get("Cookie", ""))
            return self.reply(200, result, cookie=s.secret if self.path == "/exchange" else None)
        except Refused as failure:
            self.reply(failure.status, failure.details)
        except Exception:
            self.reply(502, {})

    do_GET = do_POST = handle_request


def serve(session, port=8791):
    # Serial handling prevents competing submissions from advancing the same key.
    with HTTPServer(("127.0.0.1", port), Phone) as server:
        server.session = session
        threading.Thread(target=server.serve_forever, daemon=True).start()
        print(json.dumps({"invite": session.invite, "port": server.server_port}), flush=True)
        try:
            for line in sys.stdin:
                action = json.loads(line)
                if action == "stop":
                    break
                if action != "status":
                    session.approve(action["approve"])
                session.valid()
                print(json.dumps({"code": session.code, "approved": bool(session.key),
                                  "id": session.command and session.command["id"]}), flush=True)
        finally:
            session.expiry = 0
            server.shutdown()


if __name__ == "__main__":
    config = json.loads(sys.stdin.readline())
    env = Path(os.environ["CREDENTIALS_DIRECTORY"], "account").read_text().splitlines()
    account = dict(line.split("=", 1) for line in env if line.startswith(("TEST_ACCESS_TOKEN=", "TEST_CLIENT_ID=")))
    serve(Session(**config, request=link_api(config["peer"], account)))
