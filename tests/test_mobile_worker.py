"""Unit tests for the restricted remote-browser worker."""

import importlib.util
import unittest
from pathlib import Path
from unittest.mock import patch

MODULE_PATH = Path(__file__).parents[1] / "mobile-gateway" / "worker.py"
SPEC = importlib.util.spec_from_file_location("omnex_worker", MODULE_PATH)
worker = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(worker)


class WorkerValidationTests(unittest.TestCase):
    def setUp(self):
        self.hosts = worker.ALLOWED_HOSTS
        worker.ALLOWED_HOSTS = {"docs.example.com"}

    def tearDown(self):
        worker.ALLOWED_HOSTS = self.hosts

    @patch("socket.getaddrinfo", return_value=[(None, None, None, None, ("93.184.216.34", 443))])
    def test_allows_exact_approved_public_https_host(self, _dns):
        self.assertEqual(
            worker.validate_url("https://docs.example.com/guide"),
            "https://docs.example.com/guide",
        )

    def test_rejects_unapproved_host_and_http(self):
        with self.assertRaises(ValueError):
            worker.validate_url("https://example.org/")
        with self.assertRaises(ValueError):
            worker.validate_url("http://docs.example.com/")

    def test_rejects_url_credentials_and_nonstandard_port(self):
        with self.assertRaises(ValueError):
            worker.validate_url("https://user:pass@docs.example.com/")
        with self.assertRaises(ValueError):
            worker.validate_url("https://docs.example.com:8443/")

    @patch("socket.getaddrinfo", return_value=[(None, None, None, None, ("127.0.0.1", 443))])
    def test_rejects_private_dns_destination(self, _dns):
        with self.assertRaises(ValueError):
            worker.validate_url("https://docs.example.com/")

    @patch("socket.getaddrinfo", return_value=[(None, None, None, None, ("93.184.216.34", 443))])
    def test_task_grammar_is_explicit_and_narrow(self, _dns):
        self.assertEqual(
            worker.parse_task("open https://docs.example.com/guide"),
            "https://docs.example.com/guide",
        )
        self.assertEqual(
            worker.parse_task("open https://docs.example.com/guide then find the contact page"),
            "https://docs.example.com/guide",
        )
        with self.assertRaises(ValueError):
            worker.parse_task("click the login button")
        with self.assertRaises(ValueError):
            worker.parse_task("open https://example.org/")


if __name__ == "__main__":
    unittest.main()
