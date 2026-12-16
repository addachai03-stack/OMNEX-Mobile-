"""Offline tests for the OMNEX mobile gateway queue."""
import importlib
import os
import tempfile
import unittest
from pathlib import Path

os.environ["OMNEX_GATEWAY_TOKEN"] = "mobile-test-token-" + ("m" * 40)
os.environ["OMNEX_WORKER_TOKEN"] = "worker-test-token-" + ("w" * 40)
os.environ["OMNEX_ALLOWED_ORIGINS"] = "https://omnex.example"

from starlette.testclient import TestClient

gateway = importlib.import_module("mobile-gateway.gateway")


class GatewayTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        gateway.DB_PATH = Path(self.temp.name) / "test.sqlite3"
        self.client = TestClient(gateway.app)
        self.mobile = {"Authorization": "Bearer " + os.environ["OMNEX_GATEWAY_TOKEN"]}
        self.worker = {
            "Authorization": "Bearer " + os.environ["OMNEX_WORKER_TOKEN"],
            "X-Omnex-Worker": "test-worker",
        }

    def tearDown(self):
        self.temp.cleanup()

    def test_mobile_auth_required(self):
        self.assertEqual(self.client.get("/api/v1/health").status_code, 401)
        self.assertEqual(self.client.get("/api/v1/health", headers=self.mobile).json()["status"], "ok")

    def test_only_dry_run_tasks_are_accepted_and_persisted(self):
        refused = self.client.post(
            "/api/v1/tasks", headers=self.mobile, json={"text": "do something", "mode": "drive"}
        )
        self.assertEqual(refused.status_code, 403)
        accepted = self.client.post(
            "/api/v1/tasks", headers=self.mobile, json={"text": "inspect a public page", "mode": "dry-run"}
        )
        self.assertEqual(accepted.status_code, 202)
        task_id = accepted.json()["task_id"]
        listed = self.client.get("/api/v1/tasks", headers=self.mobile).json()["tasks"]
        self.assertEqual(listed[0]["id"], task_id)
        self.assertEqual(listed[0]["status"], "queued")

    def test_worker_owns_claim_and_must_verify_completion(self):
        created = self.client.post(
            "/api/v1/tasks", headers=self.mobile, json={"text": "inspect a page"}
        ).json()
        task_id = created["task_id"]
        claim = self.client.post("/internal/claim", headers=self.worker).json()["task"]
        self.assertEqual(claim["id"], task_id)

        unverified = self.client.post(
            f"/internal/tasks/{task_id}/status",
            headers=self.worker,
            json={"status": "completed", "summary": "done", "verified": False},
        )
        self.assertEqual(unverified.status_code, 409)

        verified = self.client.post(
            f"/internal/tasks/{task_id}/status",
            headers=self.worker,
            json={"status": "completed", "summary": "result checked", "verified": True},
        )
        self.assertEqual(verified.status_code, 200)
        self.assertTrue(verified.json()["task"]["verified"])

    def test_other_worker_cannot_read_claimed_task(self):
        task_id = self.client.post(
            "/api/v1/tasks", headers=self.mobile, json={"text": "inspect a page"}
        ).json()["task_id"]
        self.client.post("/internal/claim", headers=self.worker)
        other = {
            "Authorization": self.worker["Authorization"],
            "X-Omnex-Worker": "other-worker",
        }
        self.assertEqual(self.client.get(f"/internal/tasks/{task_id}", headers=other).status_code, 403)


if __name__ == "__main__":
    unittest.main()
