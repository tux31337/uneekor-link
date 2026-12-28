"""Read-only checks for the Seoul Link DEV origin. Run on the administrator allowlist."""
from http.client import HTTPSConnection
import ssl
from uuid import UUID

HOST = "54.180.163.150"
DEVICE = str(UUID(int=1))


def check():
    http = HTTPSConnection(HOST, timeout=10, context=ssl.create_default_context())
    http.connect()
    print(http.sock.version(), http.sock.getpeercert()["notAfter"])
    bad = []
    cases = {
        ("GET", 204): ["/shared/healthz"],
        ("GET", 401): [
            "/shared/v1/devices", "/shared/v1/commands", "/shared/v1/selected-device",
            f"/shared/v1/devices/{DEVICE}/gameday-update?catalog=true",
            "/shared/v1/report-requests", f"/shared/v1/report-jobs/{DEVICE}",
            f"/shared/v1/report-jobs/by-key/{DEVICE}", "/admin/devices",
            "/admin/deployments", "/admin/system",
        ],
        ("POST", 401): [
            "/shared/v1/assistant", "/shared/v1/chats/sync",
            "/shared/v1/report-devices", "/shared/v1/report-requests",
            "/shared/v1/report-jobs", f"/shared/v1/report-jobs/{DEVICE}/stop",
            f"/shared/v1/report-jobs/{DEVICE}/resume",
            f"/shared/v1/report-jobs/{DEVICE}/finish",
        ],
        ("PUT", 401): [f"/shared/v1/report-jobs/{DEVICE}/files/0"],
        ("PUT", 404): [f"/shared/v1/report-jobs/{DEVICE}/files/left"],
        ("GET", 404): [
            f"/shared/v1/devices/{DEVICE}/gameday-install", "/shared/v1/chats/sync",
            "/shared/admin/", "/shared/027/v1/report-requests",
        ],
        ("POST", 404): [
            f"/shared/v1/report-jobs/{DEVICE}/delete", "/shared/v1/report-jobs/bad-id/resume",
            "/shared/027/v1/chats/sync",
        ],
        ("GET", 200): ["/admin/", "/admin/system.js", "/admin/admin.js", "/admin/deployments.js"],
    }
    # Send no credentials, session cookies, valid request keys or shot data.
    try:
        for (method, expected), paths in cases.items():
            for path in paths:
                http.request(method, path, b"{}" if method == "POST" else None,
                             {"Content-Type": "application/json"})
                response = http.getresponse()
                body = response.read()
                if response.status != expected:
                    bad.append((method, path, response.status, expected))
                elif path == "/admin/system.js" and not all(
                    marker in body for marker in (b"link-shared", b"report_lookup")
                ):
                    bad.append(("outdated admin asset", path))
    finally:
        http.close()
    if bad:
        for failure in bad:
            print(*failure)
        raise SystemExit(1)
    print("DEV checks passed", sum(map(len, cases.values())))


if __name__ == "__main__":
    check()
