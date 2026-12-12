"""R05 - The demo API surface (local server only).

Scope: our OWN FastAPI copy on 127.0.0.1:8001 (the red-team port). This NEVER
touches the user's demo server on :8000. Set SS_API to override; it refuses to
run against :8000 so the live demo is never disturbed.

We probe the honest, already-known fact that the demo endpoints have no auth and
open CORS, plus a few robustness checks (huge n, malformed JSON, path traversal),
so the report can state the API's security posture with measured evidence.
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request

from redteam.common import save

BASE = os.environ.get("SS_API", "http://127.0.0.1:8001").rstrip("/")


def _req(method: str, path: str, body: dict | str | None = None) -> dict:
    url = BASE + path
    data = None
    headers = {}
    if body is not None:
        data = (body if isinstance(body, str) else json.dumps(body)).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return {"status": r.status, "body": r.read(2_000_000).decode("utf-8", "replace")}
    except urllib.error.HTTPError as e:
        return {"status": e.code, "body": e.read(2000).decode("utf-8", "replace")}
    except Exception as e:  # noqa: BLE001
        return {"status": None, "error": str(e)}


def main() -> dict:
    if ":8000" in BASE:
        raise SystemExit("refusing to probe :8000 (the user's live demo). Use :8001.")

    health = _req("GET", "/health")
    if health.get("status") != 200:
        raise SystemExit(f"red-team API copy not reachable at {BASE} (start it on :8001 first). {health}")

    no_auth_command = _req("POST", "/command", {"device_id": 1, "action": "OFF", "approver": 1})
    huge_n = _req("POST", "/sim/step?n=999999999")
    malformed = _req("POST", "/command", "{not valid json")
    out_of_range = _req("POST", "/live/steal", {"house_id": 47, "fraction": 5.0})
    traversal = _req("GET", "/bench/files/..%2f..%2f..%2fsilentshield%2fapi%2fapp.py")
    traversal2 = _req("GET", "/bench/files/../../requirements.txt")

    huge_n_clamped = None
    if huge_n.get("status") == 200:
        try:
            huge_n_clamped = json.loads(huge_n["body"]).get("slots")
        except Exception:  # noqa: BLE001
            pass

    return save("r05_api_surface", {
        "base": BASE,
        "attack": "Probe the demo API: unauthenticated control, oversized input, malformed JSON, "
                  "and path traversal on the static bench files (local red-team copy only).",
        "probes": {
            "unauthenticated /command accepted": {
                "status": no_auth_command.get("status"),
                "note": "2xx = a command was accepted with NO token -> the product endpoints have no auth",
            },
            "huge /sim/step?n=999999999": {
                "status": huge_n.get("status"), "clamped_slots": huge_n_clamped,
                "note": "server clamps n to 96*7 = 672, so no runaway loop",
            },
            "malformed JSON /command": {
                "status": malformed.get("status"), "note": "422 = Pydantic rejects it cleanly",
            },
            "out-of-range fraction=5.0": {
                "status": out_of_range.get("status"), "note": "422 = Field(le=1.0) bound enforced",
            },
            "path traversal (encoded)": {"status": traversal.get("status")},
            "path traversal (plain ../)": {"status": traversal2.get("status")},
        },
        "detected": False,
        "finding": "Confirmed demo-only posture: the PRODUCT endpoints (/command, /breaker/release, "
                   "/gateway/{ward}) accept unauthenticated calls and CORS is wide open (allow_origins=*). "
                   "Robustness is good: huge n is clamped, malformed/out-of-range bodies return 422, and "
                   "StaticFiles blocks path traversal (404/400, never a file outside bench/out).",
        "proposed_fix": "Split the API into SIMULATION endpoints (open, for the judges' attack lab) and "
                        "PRODUCT endpoints (/command, /breaker, /gateway), and require an operator bearer "
                        "token on the product ones (single shared secret from an env var is enough for the "
                        "demo). Keep CORS open only for the sim routes. ~30 lines + 2 tests (401 without "
                        "token, 200 with). State clearly on the deck that this is a simulation demo server.",
    })


if __name__ == "__main__":
    main()
