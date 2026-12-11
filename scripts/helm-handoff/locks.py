"""Convert a Differently stack diff to a Helm image-lock overlay."""

import re

_SHA256 = re.compile(r"sha256:[0-9a-f]{64}")
_TAG = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}")


def overlay(diff: dict, stack: str) -> dict:
    """Build locks from an unpinned ``differently diff -o json``.

    Differently emits ``changes[].images`` for stack deployment changes.
    ``image`` is what the chart renders; ``ref`` is its tag-less pinned form.
    Use ``image`` as the key so Helm can match the exact repository and tag.
    Raise ValueError if there is no unambiguous set of pins for this stack.
    """
    if not isinstance(stack, str) or not stack.strip():
        raise ValueError("a stack name is required")
    if not isinstance(diff, dict) or not isinstance(diff.get("changes"), list):
        raise ValueError("expected differently diff JSON with a changes list")
    if diff.get("ok", True) is not True or diff.get("blocked", 0) != 0:
        raise ValueError("the plan contains blocked changes")
    changes = diff["changes"]
    if any(not isinstance(change, dict) for change in changes):
        raise ValueError("expected objects in the differently diff changes list")

    matches = [
        change for change in changes
        if change.get("kind") == "stack" and change.get("name") == stack
    ]
    if not matches:
        raise ValueError(f"no change for stack {stack!r} in the diff")
    if len(matches) != 1:
        raise ValueError(f"ambiguous diff: multiple changes for stack {stack!r}")
    change = matches[0]
    if change.get("action") == "blocked":
        raise ValueError(f"the diff for stack {stack!r} is blocked")
    images = change.get("images")
    if not isinstance(images, list) or not images:
        raise ValueError(f"no resolved images for stack {stack!r} in the diff")

    locks = {}
    for index, row in enumerate(images):
        label = f"stack {stack!r} image #{index + 1}"
        if not isinstance(row, dict):
            raise ValueError(f"{label}: expected an image object")
        image = row.get("image")
        if not isinstance(image, str) or "@" in image or row.get("pinned"):
            raise ValueError(f"{label}: expected an unpinned repository:tag reference")
        repo, sep, tag = image.rpartition(":")
        if (not sep or not repo or repo.startswith("/") or repo.endswith("/")
                or "//" in repo or ":" in repo.rsplit("/", 1)[-1]
                or any(ch.isspace() for ch in repo) or not _TAG.fullmatch(tag)):
            raise ValueError(f"{label}: expected an explicit repository:tag reference")
        digest = row.get("digest")
        if not isinstance(digest, str) or not _SHA256.fullmatch(digest):
            raise ValueError(f"{label} ({image!r}): missing or invalid sha256 digest")
        if "ref" in row and row["ref"] != f"{repo}@{digest}":
            raise ValueError(f"{label} ({image!r}): conflicting pinned ref")
        if image in locks and locks[image] != digest:
            raise ValueError(f"stack {stack!r}: conflicting digests for {image!r}")
        locks[image] = digest
    return {"imageLocks": locks}
