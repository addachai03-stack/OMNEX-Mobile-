import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mobile-gateway"))

from action_policy import (
    ActionPolicyError,
    validate_action_proposal,
    validate_page_url,
)


HOSTS = {"example.com"}


class ActionPolicyTests(unittest.TestCase):
    def test_allows_approved_click_proposal_but_never_enables_execution(self):
        result = validate_action_proposal(
            {"action": "click", "url": "https://example.com/", "target": "Continue", "target_role": "button"},
            HOSTS,
        )
        self.assertTrue(result["approval_required"])
        self.assertFalse(result["execution_enabled"])

    def test_rejects_unapproved_host(self):
        with self.assertRaises(ActionPolicyError):
            validate_page_url("https://evil.example/", HOSTS)

    def test_rejects_password_and_payment_targets(self):
        for target in ("Password", "UPI ID", "Credit card number", "OTP"):
            with self.subTest(target=target):
                with self.assertRaises(ActionPolicyError):
                    validate_action_proposal(
                        {
                            "action": "fill",
                            "url": "https://example.com/",
                            "target": target,
                            "target_role": "textbox",
                            "value": "anything",
                        },
                        HOSTS,
                    )

    def test_rejects_arbitrary_css_or_xpath_selector_shape(self):
        with self.assertRaises(ActionPolicyError):
            validate_action_proposal(
                {
                    "action": "click",
                    "url": "https://example.com/",
                    "target": "xpath=//button",
                    "target_role": "button",
                },
                HOSTS,
            )

    def test_rejects_custom_ports_and_http(self):
        for url in ("http://example.com/", "https://example.com:8443/"):
            with self.subTest(url=url):
                with self.assertRaises(ActionPolicyError):
                    validate_page_url(url, HOSTS)

    def test_press_is_limited_to_safe_keys(self):
        for value in ("Enter", "Control+L"):
            with self.subTest(value=value), self.assertRaises(ActionPolicyError):
                validate_action_proposal(
                    {
                        "action": "press",
                        "url": "https://example.com/",
                        "target": "Search",
                        "target_role": "searchbox",
                        "value": value,
                    },
                    HOSTS,
                )

    def test_scroll_direction_is_normalized(self):
        result = validate_action_proposal(
            {"action": "scroll", "url": "https://example.com/", "target_role": "document", "value": "DOWN"},
            HOSTS,
        )
        self.assertEqual(result["value"], "down")


if __name__ == "__main__":
    unittest.main()
