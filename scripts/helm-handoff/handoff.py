"""Read-only OpenWork release checks. Only the lock command outputs Helm values."""

import argparse
import hashlib
import json
import subprocess
import sys
from pathlib import Path

from behavior import behavior
from capture import capture
from inventory import audit
from locks import overlay
from manifests import load_manifests
from parity import compare


def unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate field")
    return result


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"), object_pairs_hook=unique,
                      parse_constant=lambda _: invalid_number())


def invalid_number():
    raise ValueError("invalid JSON number")


def arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    lock = commands.add_parser("lock", help="produce the imageLocks overlay from Differently JSON")
    lock.add_argument("diff")
    lock.add_argument("--stack", required=True)
    for name, description in [("compare", "compare complete Helm renders including hooks"),
                              ("behavior", "compare GET /v1/org responses by persona")]:
        cmd = commands.add_parser(name, help=description)
        cmd.add_argument("before")
        cmd.add_argument("after")
    inventory = commands.add_parser("inventory", help="account for migrated and excluded items")
    inventory.add_argument("inventory")
    verify = commands.add_parser("verify", help="check a rehearsed release against its approved inputs")
    verify.add_argument("--chart", required=True, help="exact chart archive")
    verify.add_argument("--sha256", required=True, help="trusted archive checksum, lowercase hex")
    verify.add_argument("--locks", required=True, help="approved lock JSON")
    verify.add_argument("--release", required=True)
    verify.add_argument("--namespace", required=True)
    verify.add_argument("--values", action="append", required=True)
    verify.add_argument("--upgrade", action="store_true")
    verify.add_argument("--observed", required=True, help="observed Helm manifest plus hooks")
    verify.add_argument("--personas", nargs=2, required=True, metavar=("EXPECTED", "OBSERVED"))
    verify.add_argument("--inventory", required=True)
    adopt = commands.add_parser("adopt", help="check an existing Helm release without changing ownership")
    for key in ["release", "namespace", "context"]:
        adopt.add_argument("--" + key, required=True)
    adopt.add_argument("candidate", help="complete proposed manifest including hooks")
    return parser.parse_args()


def verify(args):
    chart = Path(args.chart).resolve()
    if hashlib.sha256(chart.read_bytes()).hexdigest() != args.sha256:
        return ["chart-digest-mismatch"]
    locks = read_json(args.locks)
    if set(locks) != {"imageLocks"} or not locks["imageLocks"]:
        raise ValueError("expected lock overlay")
    command = ["helm", "template", "--namespace=" + args.namespace]
    if args.upgrade:
        command.append("--is-upgrade")
    for path in args.values:
        command.extend(["-f", str(Path(path).resolve())])
    command.extend(["-f", "-", "--", args.release, str(chart)])
    rendered = subprocess.check_output(command, input=json.dumps(locks), text=True,
                                       stderr=subprocess.DEVNULL, timeout=60)
    # Older charts can silently ignore imageLocks. Check the actual output too.
    expected = load_manifests(rendered)
    approved = {ref.rsplit(":", 1)[0] + "@" + digest for ref, digest in locks["imageLocks"].items()}
    images = set()
    for resource in expected:
        spec = resource.get("spec", {})
        if resource["kind"] == "CronJob":
            spec = spec["jobTemplate"]["spec"]
        if "template" in spec:
            spec = spec["template"]["spec"]
        for field in ("initContainers", "containers", "ephemeralContainers"):
            images.update(container["image"] for container in spec.get(field, []))
    if not images or images != approved:
        return ["image-lock-mismatch"]
    changes = compare(expected, load_manifests(Path(args.observed).read_text(encoding="utf-8")))
    changes.extend(behavior(*(read_json(p) for p in args.personas)))
    inventory = read_json(args.inventory)
    changes.extend(audit(inventory))
    if not changes and not inventory["source"]:
        return ["empty-source-inventory"]
    return changes


def check(args):
    if args.command == "verify":
        return verify(args)
    if args.command == "behavior":
        return behavior(read_json(args.before), read_json(args.after))
    if args.command == "inventory":
        return audit(read_json(args.inventory))
    if args.command == "adopt":
        before = capture(args.release, args.namespace, args.context)
        after = args.candidate
    else:
        before = Path(args.before).read_text(encoding="utf-8")
        after = args.after
    return compare(load_manifests(before), load_manifests(Path(after).read_text(encoding="utf-8")))


def main():
    args = arguments()
    try:
        if args.command == "lock":
            print(json.dumps(overlay(read_json(args.diff), args.stack), sort_keys=True, indent=2))
            return 0
        changes = check(args)
        print(json.dumps({"check": args.command, "ok": not changes, "changes": changes}, sort_keys=True))
        return 1 if changes else 0
    except Exception:
        # Parser and Helm exceptions can embed full input lines, including Secret data.
        print(f"{args.command}: could not verify inputs; check format, files and Helm access", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
