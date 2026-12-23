import unittest

from locks import overlay

_D1 = "sha256:" + "1" * 64
_D2 = "sha256:" + "2" * 64


def image(ref="ghcr.io/example/web:v1", digest=_D1):
    return {
        "image": ref,
        "digest": digest,
        "ref": f"{ref.rsplit(':', 1)[0]}@{digest}",
        "where": ["Deployment/web, container web"],
    }


def diff(*images):
    # Wire shape: differently cmd/differently/apply.go (diffCmd, planned)
    # and cmd/differently/stack_images.go (stackImage).
    return {
        "changes": [{"kind": "stack", "name": "openwork", "action": "create",
                     "images": list(images)}],
        "blocked": 0,
        "toApply": 1,
        "ok": True,
        "exit": 0,
        "reasons": [],
        "next": [],
    }


class OverlayTests(unittest.TestCase):
    def test_rejects_blocked_plan_even_with_resolved_images(self):
        for fields in ({'ok': False}, {'blocked': 1}):
            with self.assertRaises(ValueError):
                overlay(dict(diff(image()), **fields), 'openwork')

    def test_uses_exact_image_keys_for_selected_stack(self):
        plan = diff(image(), image("mirror.example:5000/sample/web:RC_2", _D2),
                    image("ghcr.io/example/web:v2", _D2))
        plan["changes"] += [
            {"kind": "pool", "name": "openwork", "action": "create"},
            {"kind": "stack", "name": "other", "action": "change", "images": [
                image(digest=_D2), image("ghcr.io/example/other:v1")]},
        ]
        self.assertEqual(overlay(plan, "openwork"), {"imageLocks": {
            "ghcr.io/example/web:v1": _D1,
            "mirror.example:5000/sample/web:RC_2": _D2,
            "ghcr.io/example/web:v2": _D2,
        }})

    def test_duplicate_identical_pins_are_harmless(self):
        self.assertEqual(overlay(diff(image(), image()), "openwork"),
                         {"imageLocks": {"ghcr.io/example/web:v1": _D1}})

    def test_conflicting_pins_for_same_image_fail(self):
        with self.assertRaisesRegex(ValueError, "conflicting digests"):
            overlay(diff(image(), image(digest=_D2)), "openwork")

    def test_conflicting_canonical_pin_fails(self):
        for ref in (f"ghcr.io/example/web@{_D2}", f"ghcr.io/example/other@{_D1}"):
            with self.subTest(ref=ref), self.assertRaisesRegex(ValueError, "conflicting pinned ref"):
                overlay(diff(dict(image(), ref=ref)), "openwork")

    def test_missing_or_ambiguous_stack_fails(self):
        plan = diff(image())
        with self.assertRaisesRegex(ValueError, "no change for stack"):
            overlay(plan, "elsewhere")
        plan["changes"] *= 2
        with self.assertRaisesRegex(ValueError, "ambiguous diff"):
            overlay(plan, "openwork")

    def test_blocked_stack_fails_even_with_images(self):
        plan = diff(image())
        plan["changes"][0]["action"] = "blocked"
        with self.assertRaisesRegex(ValueError, "is blocked"):
            overlay(plan, "openwork")

    def test_missing_images_fail(self):
        plan = diff()
        with self.assertRaisesRegex(ValueError, "no resolved images"):
            overlay(plan, "openwork")
        del plan["changes"][0]["images"]
        with self.assertRaisesRegex(ValueError, "no resolved images"):
            overlay(plan, "openwork")

    def test_missing_or_invalid_sha256_fails(self):
        for digest in (None, "", "sha256:short", "sha256:" + "A" * 64):
            row = image(digest=digest)
            if digest is None:
                del row["digest"]
            with self.subTest(digest=digest), self.assertRaisesRegex(ValueError, "invalid sha256 digest"):
                overlay(diff(image(), row), "openwork")

    def test_does_not_invent_tags_for_untagged_or_pinned_images(self):
        for ref in ("web", "mirror.example:5000/sample/web", "web:", f"web@{_D1}", f"web:v1@{_D1}"):
            with self.subTest(ref=ref), self.assertRaisesRegex(ValueError, "repository:tag"):
                overlay(diff(image(ref)), "openwork")

    def test_malformed_diff_fails(self):
        for plan in ([], {}, {"changes": {}}, {"changes": [None]}):
            with self.subTest(plan=plan), self.assertRaisesRegex(ValueError, "changes list"):
                overlay(plan, "openwork")


if __name__ == "__main__":
    unittest.main()
