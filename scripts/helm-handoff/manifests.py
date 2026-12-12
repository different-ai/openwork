"""Load rendered Helm manifests without including their contents in errors."""

import re

import yaml
from yaml.events import AliasEvent
from yaml.nodes import ScalarNode


class _ManifestError(ValueError):
    """An error with a fixed, safe message."""


class _ManifestLoader(yaml.SafeLoader):
    def compose_node(self, parent, index):
        if self.check_event(AliasEvent):
            raise _ManifestError("YAML aliases are not supported.")
        return super().compose_node(parent, index)

    def construct_mapping(self, node, deep=False):
        if not isinstance(node, yaml.nodes.MappingNode):
            return super().construct_mapping(node, deep=deep)
        mapping = {}
        for key_node, value_node in node.value:
            key = self.construct_object(key_node, deep=deep)
            if key in mapping:
                raise _ManifestError("Duplicate YAML mapping key.")
            mapping[key] = self.construct_object(value_node, deep=deep)
        return mapping


_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
_GROUP = re.compile(rf"{_LABEL}(?:\.{_LABEL})*")
_VERSION = re.compile(r"[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?")
_KIND = re.compile(r"[A-Za-z][A-Za-z0-9]*")
_NAMESPACE = re.compile(_LABEL)
_INVALID_NAME_CHAR = re.compile(r"[\s/%\x00-\x1f\x7f-\x9f]")


def _identity(manifest):
    if not isinstance(manifest, dict):
        raise _ManifestError("A manifest document must be a mapping.")
    api_version = manifest.get("apiVersion")
    kind = manifest.get("kind")
    metadata = manifest.get("metadata")
    if (
        not isinstance(api_version, str)
        or not isinstance(kind, str)
        or not _KIND.fullmatch(kind)
        or not isinstance(metadata, dict)
    ):
        raise _ManifestError("Invalid manifest identity.")
    group, slash, version = api_version.rpartition("/")
    if not _VERSION.fullmatch(version) or (
        slash and (len(group) > 253 or not _GROUP.fullmatch(group))
    ):
        raise _ManifestError("Invalid manifest identity.")
    name = metadata.get("name")
    namespace = metadata.get("namespace", "")
    if (
        not isinstance(name, str)
        or not name
        or name in {".", ".."}
        or _INVALID_NAME_CHAR.search(name)
        or not isinstance(namespace, str)
        or ("namespace" in metadata and not _NAMESPACE.fullmatch(namespace))
    ):
        raise _ManifestError("Invalid manifest identity.")
    # Serving the same resource through another API version does not change its identity.
    return group, kind, namespace, name


def load_manifests(text: str) -> list[dict]:
    """Parse nonempty YAML documents in order and reject ambiguous identities.

    An omitted namespace stays unspecified: Helm's release namespace is not
    available here. Raises ValueError with a message that contains no input.
    """
    if not isinstance(text, str):
        raise _ManifestError("Manifest input must be text.")
    manifests = []
    seen = set()
    try:
        loader = _ManifestLoader(text)
        try:
            while loader.check_node():
                node = loader.get_node()
                if (
                    isinstance(node, ScalarNode)
                    and node.tag == "tag:yaml.org,2002:null"
                    and node.start_mark.index == node.end_mark.index
                ):
                    # The parser synthesizes a zero-width scalar for a bare separator.
                    continue
                manifest = loader.construct_document(node)
                identity = _identity(manifest)
                if identity in seen:
                    raise _ManifestError("Duplicate manifest identity.")
                seen.add(identity)
                manifests.append(manifest)
        finally:
            loader.dispose()
    except _ManifestError:
        raise
    except (yaml.YAMLError, ValueError, TypeError, OverflowError, RecursionError):
        # Do not retain parser errors; they can embed snippets of Secret manifests.
        pass
    else:
        if not manifests:
            raise _ManifestError("No manifests found.")
        return manifests
    raise _ManifestError("Invalid YAML manifest input.")
