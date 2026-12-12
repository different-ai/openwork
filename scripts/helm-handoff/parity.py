"""Compare rendered manifests without exposing resource identities or values."""

import json
import math


_ROLLOUT_PATHS = {
    ("", "Pod"): ("spec",),
    ("", "ReplicationController"): ("spec", "template"),
    ("apps", "Deployment"): ("spec", "template"),
    ("apps", "DaemonSet"): ("spec", "template"),
    ("apps", "StatefulSet"): ("spec", "template"),
    ("apps", "ReplicaSet"): ("spec", "template"),
    ("batch", "Job"): ("spec", "template"),
    ("batch", "CronJob"): ("spec", "jobTemplate", "spec", "template"),
}
_INVALID = "Expected lists of named Kubernetes objects with JSON-compatible values"


def _validate(value):
    kind = type(value)
    if kind is dict:
        for key, item in value.items():
            if type(key) is not str:
                raise ValueError(_INVALID)
            _validate(item)
    elif kind is list:
        for item in value:
            _validate(item)
    elif kind is float:
        if not math.isfinite(value):
            raise ValueError(_INVALID)
    elif kind not in (str, int, bool, type(None)):
        raise ValueError(_INVALID)


def _token(value):
    if type(value) is not str or not value or any(c.isspace() for c in value):
        raise ValueError(_INVALID)
    return value


def _canonical(value):
    # JSON distinguishes bool, integer, and float; Python equality conflates them.
    try:
        return json.dumps(value, sort_keys=True, allow_nan=False)
    except (ValueError, OverflowError):
        raise ValueError(_INVALID) from None


def _split(obj, path):
    """Return the rollout subtree and the remainder, without modifying input."""
    if not path:
        return obj, None
    key, *tail = path
    if key not in obj:
        return None, obj
    if type(obj[key]) is not dict:
        raise ValueError(_INVALID)
    rollout, remaining = _split(obj[key], tail)
    config = obj.copy()
    if remaining is None:
        del config[key]
    else:
        config[key] = remaining
    return rollout, config


def _index(objects):
    if type(objects) is not list:
        raise ValueError(_INVALID)
    result = {}
    for obj in objects:
        if type(obj) is not dict or type(obj.get("metadata")) is not dict:
            raise ValueError(_INVALID)
        _validate(obj)
        version = _token(obj.get("apiVersion")).split("/")
        if len(version) > 2 or not all(version):
            raise ValueError(_INVALID)
        group = version[0] if len(version) == 2 else ""
        kind = _token(obj.get("kind"))
        if kind == "List":
            raise ValueError(_INVALID)
        metadata = obj["metadata"]
        # A missing namespace stays unspecified; the comparator has no cluster context.
        namespace = _token(metadata["namespace"]) if "namespace" in metadata else ""
        identity = (group, kind, namespace, _token(metadata.get("name")))
        if identity in result:
            raise ValueError("Duplicate Kubernetes resource identity")
        if (group, kind) in _ROLLOUT_PATHS:
            rollout, config = _split(obj, _ROLLOUT_PATHS[group, kind])
        else:
            rollout, config = None, obj
        result[identity] = (_canonical(rollout), _canonical(config))
    return result


def compare(before, after):
    """Return sorted {'change': category} entries, raising ValueError on invalid input.

    Reports one entry per resource per applicable category. A workload's pod
    template (or Pod spec) is rollout; other fields are config. Core Secret
    edits are always secret changes. Additions/removals are lifecycle changes.
    Object key and resource order do not matter; nested list order does.
    """
    try:
        old, new = _index(before), _index(after)
    except RecursionError:
        raise ValueError(_INVALID) from None
    changes = ["resource_removed"] * len(old.keys() - new.keys())
    changes += ["resource_added"] * len(new.keys() - old.keys())
    for identity in old.keys() & new.keys():
        if identity[:2] == ("", "Secret"):
            if old[identity] != new[identity]:
                changes.append("secret_changed")
        else:
            rollout, config = old[identity]
            new_rollout, new_config = new[identity]
            if rollout != new_rollout:
                changes.append("rollout_changed")
            if config != new_config:
                changes.append("config_changed")
    return [{"change": category} for category in sorted(changes)]
