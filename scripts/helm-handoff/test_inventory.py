import pathlib
import subprocess
import sys
import unittest

from inventory import audit


def item(key="opaque-1", owner="opaque-owner", visibility="opaque-scope"):
    return {"key": key, "kind": "item", "owner": owner, "visibility": visibility}


def automation(paused):
    return dict(item("opaque-2"), kind="automation", paused=paused)


def snapshot(source, target, exclusions=None):
    return {"source": source, "target": target, "exclusions": [] if exclusions is None else exclusions}


class InventoryTest(unittest.TestCase):
    def test_match_with_reordering_exclusion_and_paused_target(self):
        data = snapshot(
            [item(), automation(False), item("skip-key")],
            [automation(True), item()],
            ["skip-key"],
        )
        self.assertEqual(audit(data), [])

    def test_missing_extra_excluded_and_unknown_keys(self):
        data = snapshot([item(), item("skip-key")], [item("new-key"), item("skip-key")],
                        ["skip-key", "unknown-key"])
        self.assertEqual(audit(data), [
            "excluded-item-on-target", "extra-target-item", "missing-target-item",
            "unknown-exclusion-key",
        ])

    def test_duplicates_are_blockers(self):
        data = snapshot([item(), item()], [item(), item()], ["opaque-1", "opaque-1"])
        self.assertEqual(audit(data), [
            "duplicate-exclusion-key", "duplicate-source-key", "duplicate-target-key",
        ])

    def test_metadata_and_running_automation(self):
        target_item = dict(item(owner="other-owner", visibility="other-scope"),
                           kind="automation", paused=False)
        self.assertEqual(audit(snapshot([item()], [target_item])), [
            "kind-mismatch", "owner-mismatch", "target-automation-not-paused", "visibility-mismatch",
        ])

    def test_running_target_automation_even_when_kinds_match(self):
        self.assertEqual(audit(snapshot([automation(False)], [automation(False)])),
                         ["target-automation-not-paused"])

    def test_malformed_input_fails_closed(self):
        cases = [
            ([], "invalid-input"),
            ({"source": [], "target": []}, "invalid-input"),
            (snapshot({}, []), "invalid-source-inventory"),
            (snapshot([], [], [None]), "invalid-exclusions"),
            (snapshot([dict(item(), content="opaque-content")], []), "invalid-source-item"),
            (snapshot([], [item(visibility=" ")]), "invalid-target-item"),
            (snapshot([], [dict(item(), kind="automation")]), "invalid-target-item"),
            (snapshot([], [automation(1)]), "invalid-target-item"),
        ]
        for data, issue in cases:
            with self.subTest(issue=issue):
                self.assertEqual(audit(data), [issue])

    def test_cli_handles_invalid_json_without_echoing_any_values(self):
        script = pathlib.Path(__file__).with_name("inventory.py")
        for text, expected, status in [
            ('{"source":[],"target":[],"exclusions":[]}', "[]\n", 0),
            ('{"source":"never-print-this",', '["invalid-input"]\n', 1),
            ('{"source":"never-print-this","source":[],"target":[],"exclusions":[]}',
             '["invalid-input"]\n', 1),
        ]:
            result = subprocess.run([sys.executable, str(script)], input=text, text=True,
                                    capture_output=True, check=False)
            self.assertEqual(result.returncode, status)
            self.assertEqual(result.stdout, expected)
            self.assertEqual(result.stderr, "")


if __name__ == "__main__":
    unittest.main()
