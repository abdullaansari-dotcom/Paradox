"""Phase 0 test: is the server alive?

TestClient pretends to be a browser, calls /health, and we check the answer.
"""

from fastapi.testclient import TestClient

from silentshield.api.app import app


def test_health_says_ok():
    client = TestClient(app)
    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "project": "SilentShield", "version": "v5"}
