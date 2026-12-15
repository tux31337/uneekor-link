import http.client
import json
import threading
import unittest
import uuid
from http.server import HTTPServer

from direct import Phone, Refused, Session


class Trial(unittest.TestCase):
    def setUp(self):
        self.device = str(uuid.uuid4())
        self.calls = []
        self.clock = 0
        self.command = dict(device_id=self.device, id=str(uuid.uuid4()), action="launcher.open",
                            state="accepted", outcome=None, observed_at_ms=None, updated_at_ms=1,
                            private="hidden")
        self.session = Session("9.9.9.9", "8.8.8.8", self.device, 480, self.request, lambda: self.clock)
        self.invite = self.session.invite

    def request(self, path, body=None):
        self.calls.append((path, body))
        if path == "devices":
            return {"devices": [{"mode": "launcher", "online": True, "id": self.device}]}
        return self.command

    def exchange(self):
        return self.session.post("/exchange", {"invite": self.invite}, "")["code"]

    def post(self, path="/status", **body):
        return self.session.post(path, body, "__Host-link-direct=" + self.session.secret)

    def test_expires(self):
        self.clock = 120
        self.assertRaises(Refused, self.exchange)

    def test_approval_and_replay(self):
        code = self.exchange()
        self.assertRaises(Refused, self.exchange)
        self.assertRaises(Refused, self.session.approve, "000000")
        self.assertRaises(Refused, self.post, "/open", key=None)
        self.assertEqual(self.post(), {"code": code})
        self.session.approve(code)
        self.assertRaises(Refused, self.session.approve, code)
        self.assertRaises(Refused, self.session.post, "/status", {}, "")
        self.assertEqual(len(self.calls), 1)
        self.clock = 480
        self.assertRaises(Refused, self.post)

    def test_scoped_command(self):
        self.session.approve(self.exchange())
        key = self.post()["key"]
        self.assertRaises(Refused, self.post, "/open", device_id="another", key=key)
        self.assertRaises(Refused, self.post, "/approve", code="123456")
        self.assertRaises(Refused, self.post, "/status", id=self.command["id"])
        result = self.post("/open", key=key)
        self.assertEqual(self.calls[-1], ("commands", dict(request_key=key, device_id=self.device,
                                                           action="launcher.open", args={})))
        self.assertNotIn("hidden", json.dumps(result))
        self.assertRaises(Refused, self.post, "/open", key=key)
        self.command["device_id"] = str(uuid.uuid4())
        self.assertRaises(Refused, self.post)

    def test_retry(self):
        self.session.approve(self.exchange())
        key = self.post()["key"]
        def lost(*args):
            raise TimeoutError()
        self.session.request = lost
        self.assertRaises(TimeoutError, self.post, "/open", key=key)
        self.session.request = self.request
        self.assertTrue(self.post()["retry"])
        self.assertEqual(self.post()["key"], key)
        self.post("/open", key=key)
        self.command.update(state="succeeded", outcome="window_visible", observed_at_ms=42)
        self.assertEqual(self.post()["command"]["observed_at_ms"], 42)

    def test_origin_peer_cookie(self):
        with HTTPServer(("127.0.0.1", 0), Phone) as server:
            server.session = self.session
            def post(**extra):
                worker = threading.Thread(target=server.handle_request)
                worker.start()
                conn = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=3)
                headers = {"Origin": "https://9.9.9.9", "Host": "9.9.9.9", "Content-Type": "application/json",
                           "X-Forwarded-For": "8.8.8.8", "X-Forwarded-Proto": "https", **extra}
                conn.request("POST", "/exchange", json.dumps({"invite": self.invite}), headers)
                res = conn.getresponse()
                res.read()
                conn.close()
                worker.join()
                return res
            for field in ["Origin", "Host", "X-Forwarded-For", "X-Forwarded-Proto", "Sec-Fetch-Site"]:
                self.assertEqual(post(**{field: "wrong"}).status, 403)
            res = post()
            self.assertEqual(res.status, 200)
            self.assertIn("Secure; HttpOnly; Path=/; SameSite=Strict", res.getheader("Set-Cookie"))


if __name__ == "__main__":
    unittest.main()
