"""Compare the effective features, roles and permissions in GET /v1/org responses."""


def _token(value):
    return isinstance(value, str) and bool(value) and value == value.strip()


def _snapshot(responses, side):
    if not isinstance(responses, dict) or not responses or not all(map(_token, responses)):
        raise ValueError(f"{side}: expected a nonempty map of anonymous personas")

    result = {}
    for persona, response in responses.items():
        if not isinstance(response, dict):
            raise ValueError(f"{side}: expected a GET /v1/org response object")
        features = response.get("features")
        if not isinstance(features, dict) or not features or not all(
            _token(key) and type(value) is bool for key, value in features.items()
        ):
            raise ValueError(f"{side}: expected a nonempty features object of booleans")
        member = response.get("currentMember")
        role = member.get("role") if isinstance(member, dict) else None
        roles = {entry.strip() for entry in role.split(",")} - {""} if isinstance(role, str) else set()
        if not roles:
            raise ValueError(f"{side}: expected a nonempty currentMember.role string")
        permissions = member.get("permissions")
        if not isinstance(permissions, list) or not all(map(_token, permissions)):
            raise ValueError(f"{side}: expected a currentMember.permissions array of keys")

        # The endpoint defines missing feature keys as off; compare only enabled keys.
        result[persona] = ({key for key, enabled in features.items() if enabled}, roles, set(permissions))
    return result


def behavior(before, after):
    """Return sorted {'change': category} entries, one per changed category per persona.

    Both snapshots must contain the same nonempty set of personas. Compare top-level
    features, currentMember.role (effective, not directRole), and effective permission
    keys. An empty permission array is valid; an absent one is not. No input keys,
    labels or values are returned or included in validation errors.
    """
    old = _snapshot(before, "before")
    new = _snapshot(after, "after")
    if old.keys() != new.keys():
        raise ValueError("expected the same personas before and after")

    changes = []
    for persona in old:
        for category, previous, current in zip(
            ("features", "roles", "permissions"), old[persona], new[persona]
        ):
            if previous != current:
                changes.append(category)
    return [{"change": category} for category in sorted(changes)]
