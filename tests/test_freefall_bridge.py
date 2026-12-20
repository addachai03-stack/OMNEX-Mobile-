"""Offline tests for the narrow Freefall protocol-v1 bridge."""

import importlib.util
import struct
import sys
import unittest
from pathlib import Path

MODULE_PATH = Path(__file__).parents[1] / "mobile-gateway" / "freefall_bridge.py"
SPEC = importlib.util.spec_from_file_location("omnex_freefall_bridge", MODULE_PATH)
bridge = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = bridge
SPEC.loader.exec_module(bridge)


class FreefallBridgeTests(unittest.TestCase):
    def test_remote_requires_wss_and_adds_protocol_path(self):
        self.assertEqual(
            bridge.validate_brain_url("wss://brain.example.com"),
            "wss://brain.example.com/v1/session",
        )
        with self.assertRaises(ValueError):
            bridge.validate_brain_url("ws://brain.example.com")
        with self.assertRaises(ValueError):
            bridge.validate_brain_url("ws://localhost")
        with self.assertRaises(ValueError):
            bridge.validate_brain_url("https://brain.example.com")
        with self.assertRaises(ValueError):
            bridge.validate_brain_url("wss://brain.example.com:80")

    def test_loopback_ws_is_allowed(self):
        self.assertEqual(
            bridge.validate_brain_url("ws://127.0.0.1:80"),
            "ws://127.0.0.1:80/v1/session",
        )

    def test_credentials_and_unknown_paths_are_rejected(self):
        with self.assertRaises(ValueError):
            bridge.validate_brain_url("wss://user:pass@brain.example.com")
        with self.assertRaises(ValueError):
            bridge.validate_brain_url("wss://brain.example.com/admin")

    def test_frame_header_matches_protocol_v1(self):
        packet = bridge.encode_screen_frame(bytes((0xFF, 0xD8)) + b"jpeg" + bytes((0xFF, 0xD9)), seq=7, timestamp=12.5)
        kind, ts, seq = struct.unpack(">BdI", packet[:13])
        self.assertEqual((kind, ts, seq), (1, 12.5, 7))
        self.assertEqual(packet[13:], bytes((0xFF, 0xD8)) + b"jpeg" + bytes((0xFF, 0xD9)))

    def test_invalid_frame_is_rejected(self):
        with self.assertRaises(ValueError):
            bridge.encode_screen_frame(b"")
        with self.assertRaises(ValueError):
            bridge.encode_screen_frame(bytes((0xFF, 0xD8)) + b"jpeg" + bytes((0xFF, 0xD9)), seq=0)
        with self.assertRaises(ValueError):
            bridge.encode_screen_frame(bytes((0xFF, 0xD8)) + b"jpeg" + bytes((0xFF, 0xD9)), timestamp=float("nan"))
        with self.assertRaises(ValueError):
            bridge.encode_screen_frame(b"not-a-jpeg")


if __name__ == "__main__":
    unittest.main()
