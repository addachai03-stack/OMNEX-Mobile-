import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mobile-gateway"))

from freefall_action_mapper import map_freefall_commands


TARGETS = [
    {"label": "Search", "role": "searchbox", "box": {"x": 10, "y": 10, "width": 200, "height": 32}},
    {"label": "Continue", "role": "button", "box": {"x": 20, "y": 80, "width": 100, "height": 40}},
    {"label": "Password", "role": "password", "box": {"x": 10, "y": 140, "width": 200, "height": 32}},
]


class FreefallActionMapperTests(unittest.TestCase):
    def test_click_coordinates_map_to_visible_named_target(self):
        proposals = map_freefall_commands(["click 50 100"], TARGETS)
        self.assertEqual(
            proposals,
            [{"action": "click", "target": "Continue", "target_role": "button", "value": ""}],
        )

    def test_type_after_click_maps_to_input_and_is_proposal_only(self):
        proposals = map_freefall_commands(["click 50 20", 'type "hello"'], TARGETS)
        self.assertEqual(len(proposals), 2)
        self.assertEqual(
            proposals[1],
            {"action": "fill", "target": "Search", "target_role": "searchbox", "value": "hello"},
        )

    def test_password_targets_are_never_proposed(self):
        proposals = map_freefall_commands(["click 50 150", 'type "secret"'], TARGETS)
        self.assertEqual(proposals, [])

    def test_disabled_targets_are_not_proposed(self):
        disabled = [
            {
                "label": "Continue",
                "role": "button",
                "enabled": False,
                "box": {"x": 20, "y": 80, "width": 100, "height": 40},
            }
        ]
        self.assertEqual(map_freefall_commands(["click 50 100"], disabled), [])

    def test_unmapped_click_does_not_guess_target_for_following_type(self):
        proposals = map_freefall_commands(["click 700 600", 'type "hello"'], TARGETS)
        self.assertEqual(proposals, [])

    def test_press_is_limited_and_targeted(self):
        proposals = map_freefall_commands(
            ["click 50 20", "press Tab", "press Control+L"], TARGETS
        )
        self.assertEqual(
            proposals,
            [
                {"action": "click", "target": "Search", "target_role": "searchbox", "value": ""},
                {
                    "action": "press",
                    "target": "Search",
                    "target_role": "searchbox",
                    "value": "tab",
                },
            ],
        )

    def test_enter_is_never_proposed_because_it_can_submit_forms(self):
        proposals = map_freefall_commands(["click 50 20", "press Enter"], TARGETS)
        self.assertEqual(
            proposals,
            [{"action": "click", "target": "Search", "target_role": "searchbox", "value": ""}],
        )

    def test_scroll_becomes_directional_proposal(self):
        proposals = map_freefall_commands(["scroll 500 500 0 -300"], TARGETS)
        self.assertEqual(
            proposals,
            [{"action": "scroll", "target": "Page", "target_role": "document", "value": "up"}],
        )


if __name__ == "__main__":
    unittest.main()
