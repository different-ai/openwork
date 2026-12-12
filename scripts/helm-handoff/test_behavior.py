import unittest

from behavior import behavior


def response(role="member", features=None, permissions=(), marker="before"):
    return {
        "organization": {"id": marker, "owner": {"email": f"{marker}@example.test"}},
        "currentMember": {
            "role": role,
            "directRole": "member",
            "permissions": list(permissions),
            "adminTeams": [{"id": marker, "name": marker}],
        },
        "features": {"browserDemonstrations": False} if features is None else features,
    }


class BehaviorTest(unittest.TestCase):
    def test_compares_effective_values_and_reports_only_change_categories(self):
        before = {"persona-1": response(), "persona-2": response()}
        after = {
            "persona-1": response(
                role="member,admin", features={"browserDemonstrations": True},
                permissions=["organization.update"], marker="after",
            ),
            "persona-2": response(features={"browserDemonstrations": True}),
        }
        self.assertEqual(behavior(before, after), [
            {"change": "features"}, {"change": "features"},
            {"change": "permissions"}, {"change": "roles"},
        ])

    def test_ignores_identity_direct_role_order_and_omitted_off_keys(self):
        before = response(
            role="member,admin", features={"workbotTeamSettings": True, "browserDemonstrations": False},
            permissions=["organization.update", "branding.update"],
        )
        after = response(
            role="admin, member", features={"workbotTeamSettings": True},
            permissions=["branding.update", "organization.update"], marker="after",
        )
        after["currentMember"]["directRole"] = "admin"
        self.assertEqual(behavior({"persona-1": before}, {"persona-1": after}), [])

    def test_fails_missing_mismatched_or_malformed_snapshots(self):
        valid = {"persona-1": response()}
        for invalid in (
            None, {}, {"persona-2": response()}, {"persona-1": {}},
            {"persona-1": {"error": "unauthorized"}},
            {"persona-1": response(features={})},
            {"persona-1": response(features={"browserDemonstrations": 1})},
            {"persona-1": response(role=" , ")},
            {"persona-1": {"features": {"browserDemonstrations": False}, "currentMember": {"role": "member"}}},
        ):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                behavior(valid, invalid)
        with self.assertRaises(ValueError):
            behavior({}, {})


if __name__ == "__main__":
    unittest.main()
