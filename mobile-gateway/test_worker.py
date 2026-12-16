"""Unit tests for the restricted OMNEX browser worker URL policy."""
from __future__ import annotations

import ipaddress
import unittest
from unittest.mock import patch

from worker import parse_task, validate_url, validate_worker_token


class WorkerTokenTests(unittest.TestCase):
    def test_trims_accidental_outer_whitespace(self):
        token = "a" * 64
        self.assertEqual(validate_worker_token("  " + token + "\n"), token)

    def test_rejects_internal_whitespace(self):
        with self.assertRaisesRegex(RuntimeError, "without spaces or newlines"):
            validate_worker_token("a" * 32 + "\n" + "b" * 32)

    def test_rejects_short_tokens(self):
        with self.assertRaisesRegex(RuntimeError, "at least 32"):
            validate_worker_token("short")


class ValidateUrlTests(unittest.TestCase):
    def setUp(self):
        self.hosts = patch("worker.ALLOWED_HOSTS", {"example.com", "www.example.com"})
        self.hosts.start()
        self.addCleanup(self.hosts.stop)

    @patch("worker.socket.getaddrinfo")
    def test_accepts_allowlisted_https_public_host(self, getaddrinfo):
        getaddrinfo.return_value = [(None, None, None, None, ("93.184.216.34", 443))]
        self.assertEqual(validate_url("https://example.com/path"), "https://example.com/path")

    def test_rejects_http(self):
        with self.assertRaisesRegex(ValueError, "Only HTTPS"):
            validate_url("http://example.com/")

    def test_rejects_unlisted_host(self):
        with self.assertRaisesRegex(ValueError, "not on OMNEX"):
            validate_url("https://not-approved.example/")

    def test_rejects_url_credentials(self):
        with self.assertRaisesRegex(ValueError, "credentials"):
            validate_url("https://user:pass@example.com/")

    def test_rejects_nonstandard_port(self):
        with self.assertRaisesRegex(ValueError, "non-standard ports"):
            validate_url("https://example.com:8443/")

    @patch("worker.socket.getaddrinfo")
    def test_rejects_private_dns_result(self, getaddrinfo):
        getaddrinfo.return_value = [(None, None, None, None, ("127.0.0.1", 443))]
        with self.assertRaisesRegex(ValueError, "Private, local"):
            validate_url("https://example.com/")

    @patch("worker.socket.getaddrinfo")
    def test_rejects_mixed_public_and_private_dns_results(self, getaddrinfo):
        getaddrinfo.return_value = [
            (None, None, None, None, ("93.184.216.34", 443)),
            (None, None, None, None, ("10.0.0.8", 443)),
        ]
        with self.assertRaisesRegex(ValueError, "Private, local"):
            validate_url("https://example.com/")

    def test_rejects_overlong_url(self):
        with self.assertRaisesRegex(ValueError, "too long"):
            validate_url("https://example.com/" + "a" * 2048)


class ParseTaskTests(unittest.TestCase):
    @patch("worker.socket.getaddrinfo")
    def test_accepts_exact_open_command(self, getaddrinfo):
        with patch("worker.ALLOWED_HOSTS", {"example.com"}):
            getaddrinfo.return_value = [(None, None, None, None, ("93.184.216.34", 443))]
            self.assertEqual(parse_task("open https://example.com/"), "https://example.com/")

    def test_rejects_free_form_actions(self):
        with self.assertRaisesRegex(ValueError, "accepts only"):
            parse_task("Open my email and send a message")

    def test_rejects_extra_command_text(self):
        with self.assertRaises(ValueError):
            parse_task("open https://example.com/ then click login")


if __name__ == "__main__":
    unittest.main()
