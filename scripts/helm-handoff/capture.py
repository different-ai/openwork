"""Capture a deployed Helm release without printing its potentially sensitive YAML."""

import json
import subprocess


class CaptureError(RuntimeError):
    """The release could not be captured consistently."""


def capture(release: str, namespace: str, context: str) -> str:
    """Return manifest and hook YAML for one deployed revision, or raise CaptureError."""
    if any(not isinstance(value, str) or not value.strip()
           for value in (release, namespace, context)):
        raise CaptureError("Release, namespace, and Kubernetes context are required")

    def helm(operation, *args):
        command = [
            "helm", *operation, *args,
            f"--namespace={namespace}", f"--kube-context={context}",
            "--", release,
        ]
        try:
            result = subprocess.run(
                command,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                check=False,
            )
            if result.returncode == 0:
                return result.stdout.decode("utf-8")
        except (OSError, ValueError):
            pass
        raise CaptureError(f"Helm {' '.join(operation)} failed")

    def deployed_revision():
        output = helm(("status",), "--output=json")
        try:
            status = json.loads(output)
            version = status["version"]
            info = status["info"]
            state = info["status"]
            last_deployed = info.get("last_deployed")
        except (ValueError, TypeError, KeyError):
            raise CaptureError("Invalid Helm release status") from None
        if type(version) is not int or version <= 0:
            raise CaptureError("Invalid Helm release revision")
        if state != "deployed":
            raise CaptureError("Latest Helm release revision is not deployed")
        return version, last_deployed

    deployed = deployed_revision()
    revision = f"--revision={deployed[0]}"
    manifest = helm(("get", "manifest"), revision)
    hooks = helm(("get", "hooks"), revision)
    if deployed_revision() != deployed:
        raise CaptureError("Deployed Helm release changed during capture")

    if not hooks.strip():
        return manifest
    if not manifest.strip():
        return hooks
    # Helm prefixes hook documents with a YAML document start marker.
    separator = "" if manifest.endswith("\n") else "\n"
    return manifest + separator + hooks
