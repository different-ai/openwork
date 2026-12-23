#!/usr/bin/env python3
"""Audit two inventory snapshots without reporting inventory values.

Input (stdin for the CLI): exactly {source, target, exclusions}. Source and
 target are lists of {key, kind, owner, visibility} records; kind is "item"
 or "automation". Automation records additionally require a boolean paused.
 Key, owner and visibility are nonempty opaque strings without surrounding
 whitespace. Keys are unique per snapshot and stable across snapshots.
 Exclusions is a list of unique source keys that must not appear on target.

Only target automations must be paused. Audit results are fixed issue codes;
 the CLI prints their JSON array and exits 1 for any blocker, otherwise 0.
"""

import json
import sys


def _token(value):
    return isinstance(value, str) and bool(value) and value == value.strip()


def _index(rows, side, issues):
    result = {}
    if not isinstance(rows, list):
        issues.add(f"invalid-{side}-inventory")
        return result

    for row in rows:
        if not isinstance(row, dict):
            issues.add(f"invalid-{side}-item")
            continue
        kind = row.get("kind")
        fields = {"key", "kind", "owner", "visibility"}
        if kind == "automation":
            fields.add("paused")
        if (
            row.keys() != fields
            or kind not in ("item", "automation")
            or not all(_token(row[field]) for field in ("key", "owner", "visibility"))
            or (kind == "automation" and type(row["paused"]) is not bool)
        ):
            issues.add(f"invalid-{side}-item")
            continue
        key = row["key"]
        if key in result:
            issues.add(f"duplicate-{side}-key")
        result[key] = row
    return result


def audit(data):
    """Return a sorted list of fixed blocking issue codes, never input values."""
    if not isinstance(data, dict) or data.keys() != {"source", "target", "exclusions"}:
        return ["invalid-input"]

    issues = set()
    source = _index(data["source"], "source", issues)
    target = _index(data["target"], "target", issues)
    exclusions = data["exclusions"]
    if not isinstance(exclusions, list) or not all(_token(key) for key in exclusions):
        issues.add("invalid-exclusions")
        return sorted(issues)
    excluded = set(exclusions)
    if len(excluded) != len(exclusions):
        issues.add("duplicate-exclusion-key")
    if issues:
        return sorted(issues)

    expected = source.keys() - excluded
    if excluded - source.keys():
        issues.add("unknown-exclusion-key")
    if excluded & target.keys():
        issues.add("excluded-item-on-target")
    if expected - target.keys():
        issues.add("missing-target-item")
    if target.keys() - source.keys():
        issues.add("extra-target-item")

    for key in expected & target.keys():
        for field in ("kind", "owner", "visibility"):
            if source[key][field] != target[key][field]:
                issues.add(f"{field}-mismatch")
    if any(row["kind"] == "automation" and not row["paused"] for row in target.values()):
        issues.add("target-automation-not-paused")
    return sorted(issues)


def _unique_object(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError("duplicate JSON field")
        obj[key] = value
    return obj


def _reject_constant(_value):
    raise ValueError("not a JSON constant")


def main():
    try:
        data = json.load(sys.stdin, object_pairs_hook=_unique_object, parse_constant=_reject_constant)
    except (ValueError, RecursionError, OSError):
        issues = ["invalid-input"]
    else:
        issues = audit(data)
    print(json.dumps(issues))
    return int(bool(issues))


if __name__ == "__main__":
    sys.exit(main())
