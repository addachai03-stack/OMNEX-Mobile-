import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mobile-gateway"))
import github_operator_worker as operator


class GitHubOperatorValidationTests(unittest.TestCase):
    def proposal(self, **overrides):
        item = {
            "id": "123e4567-e89b-12d3-a456-426614174000",
            "operation": "create_file",
            "path": "docs/new-note.md",
            "content": "# Safe proposal",
            "base_ref": "main",
        }
        item.update(overrides)
        return item

    def test_accepts_allowed_new_file(self):
        operator.validate(self.proposal())

    def test_rejects_workflow_and_secret_paths(self):
        for path in (".github/workflows/publish.yml", "docs/.env", "docs/api-secret.txt", "mobile-web/credentials.json"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                operator.validate(self.proposal(path=path))

    def test_rejects_path_traversal_and_backslashes(self):
        for path in ("docs/../mobile-web/payload.js", "docs\\\\payload.md", "/docs/absolute.md"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                operator.validate(self.proposal(path=path))

    def test_rejects_unapproved_folder_and_non_main_base(self):
        with self.assertRaises(ValueError):
            operator.validate(self.proposal(path="README.md"))
        with self.assertRaises(ValueError):
            operator.validate(self.proposal(base_ref="production"))

    def test_rejects_oversized_content(self):
        with self.assertRaises(ValueError):
            operator.validate(self.proposal(content="x" * (operator.MAX_CONTENT + 1)))

    def test_update_requires_a_40_character_blob_sha(self):
        with self.assertRaises(ValueError):
            operator.validate(self.proposal(operation="update_file"))
        operator.validate(self.proposal(operation="update_file", base_sha="a" * 40))


if __name__ == "__main__":
    unittest.main()
