"""Offline stack/Helm contract: python3 scripts/helm-handoff/test_stack.py (PyYAML + Helm)."""

import subprocess
import unittest
from pathlib import Path

import yaml

CHART = Path(__file__).resolve().parents[2] / "packaging/helm/openwork-ee"
HOST = "handoff.example.org"
INPUTS = {
    "adminEmail": "admin@example.org",
    "runnerModel": "gwm_" + "_".join(str(i) * 26 for i in range(1, 4)),
    "runnerModelProtocol": "openai-responses",
    "openworkOrganization": "org_" + "4" * 26,
}
SANDBOX = {"url": "https://sandbox.example.org", "project": "test-project", "template": "test-template"}
PARTS = ("gateway", "runner", "workbot", "computers")


def render(stack, enabled):
    parts = [stack["parts"][name] for name in enabled]
    addresses = {"web": HOST}
    values = {}
    for section in [stack, *parts]:
        for name, spec in section.get("addresses", {}).items():
            addresses[name] = f"{spec['subdomain']}.{HOST}" if "subdomain" in spec else HOST

    def put(path, value):
        *prefix, key = path.split(".")
        target = values
        for segment in prefix:
            target = target.setdefault(segment, {})
        if isinstance(value, dict):
            if "address" in value:
                host = addresses[value["address"]]
                value = host if value.get("field") == "host" else f"https://{host}"
            elif "input" in value:
                value = INPUTS[value["input"]]
            else:
                if value["need"] != "sandboxes":
                    raise AssertionError("Unexpected stack need in test fixture")
                value = SANDBOX[value["field"]]
        target[key] = value

    for section in [stack, *parts]:
        for path, value in section["values"].items():
            put(path, value)
    put(stack["secret"]["value"], "test-den-ref")
    for path in stack["secret"]["also"]:
        put(path, "test-den-ref")
    for part in parts:
        for name, spec in part.get("secrets", {}).items():
            put(spec["value"], f"test-{name}-ref")

    proc = subprocess.run(
        ["helm", "template", stack["release"], str(CHART), "--values", "-"],
        input=yaml.safe_dump(values), capture_output=True, text=True, timeout=30,
    )
    if proc.returncode:
        raise AssertionError(f"helm template failed for {', '.join(enabled) or 'base'}")
    try:
        docs = [doc for doc in yaml.safe_load_all(proc.stdout) if doc is not None]
    except yaml.YAMLError:
        raise AssertionError("Helm output is not valid YAML") from None
    return {(doc["kind"], doc["metadata"]["name"]): doc for doc in docs}


class StackTest(unittest.TestCase):
    def test_installation_profiles_preserve_differently_manifests(self):
        for name, enabled in [('minimal', ()), ('standard', ('gateway',)), ('standard', PARTS)]:
            with self.subTest(profile=name, parts=enabled):
                stack = yaml.safe_load((CHART / 'stack.yaml').read_text(encoding='utf-8'))
                expected = render(stack, enabled)
                stack['values']['installationProfile'] = name
                self.assertEqual(render(stack, enabled), expected)

    def test_opt_in_stack(self):
        stack = yaml.safe_load((CHART / "stack.yaml").read_text(encoding="utf-8"))
        web, api, models, workbot = (f"https://{prefix}{HOST}" for prefix in ("", "api.", "models.", "workbot."))
        for stage in range(len(PARTS) + 1):
            enabled = PARTS[:stage]
            with self.subTest(parts=enabled):
                if stage:
                    name = enabled[-1]
                    part = stack["parts"][name]
                    self.assertEqual(part.get("requires", []), list(enabled[-2:-1]))
                docs = render(stack, enabled)
                self.assertFalse(any(kind == "Secret" for kind, _ in docs), "Chart must reference operator-owned Secrets")
                for threshold, component in enumerate(("inference", "headless-runner", "workbot"), 1):
                    for kind in ("Deployment", "Service"):
                        self.assertEqual((kind, f"openwork-{component}") in docs, stage >= threshold)

                def pod(component):
                    return docs["Deployment", f"openwork-{component}"]["spec"]["template"]["spec"]

                def container(component):
                    return next(c for c in pod(component)["containers"] if c["name"] == component)

                def env(component):
                    return {entry["name"]: entry for entry in container(component)["env"]}

                def check(component, literals=None, refs=None):
                    entries = env(component)
                    for name, value in (literals or {}).items():
                        self.assertTrue(entries.get(name, {}).get("value") == value, f"{component}: {name}")
                    for name, (secret, key) in (refs or {}).items():
                        self.assertTrue(entries.get(name) == {"name": name, "valueFrom": {"secretKeyRef": {
                            "name": f"test-{secret}-ref", "key": key, "optional": False,
                        }}}, f"{component}: {name} must use a Secret reference")

                config = next(doc["data"] for (kind, _), doc in docs.items()
                              if kind == "ConfigMap" and "DEN_BASE_URL" in doc.get("data", {}))
                self.assertEqual(config["DEN_API_PUBLIC_URL"], api)
                self.assertEqual(config["DEN_BASE_URL"], web)
                self.assertEqual(config.get("DEN_FEATURE_WORKBOT_DIFFERENTLY"), "true" if stage == 4 else None)
                if stage >= 1:
                    service = docs["Service", "openwork-inference"]
                    port = next(port["port"] for port in service["spec"]["ports"] if port["name"] == "http")
                    proxy = f"http://{service['metadata']['name']}:{port}"
                    gateway_keys = {key: ("den", key) for key in ("INFERENCE_ADMIN_TOKEN", "INFERENCE_WEBHOOK_SECRET")}
                    gateway_env = {"GATEWAY_ENABLED": "true", "GATEWAY_PROXY_BASE_URL": proxy,
                                   "GATEWAY_PUBLIC_BASE_URL": models}
                    check("inference", gateway_env, gateway_keys)
                    check("den-api", gateway_env)
                    self.assertIn({"secretRef": {"name": "test-den-ref"}}, container("den-api")["envFrom"])
                    self.assertEqual(set(stack["parts"]["gateway"]["keys"]), gateway_keys.keys())
                if stage >= 2:
                    runner_keys = {key: ("runner", key) for key in (
                        "HEADLESS_API_TOKEN", "HEADLESS_DEN_CALLBACK_TOKEN", "HEADLESS_GRANT_KEY")}
                    self.assertEqual(set(stack["parts"]["runner"]["secrets"]["runner"]["keys"]), runner_keys.keys())
                    claim = "openwork-headless-runner"
                    self.assertIn(("PersistentVolumeClaim", claim), docs)
                    self.assertIn({"name": "data", "persistentVolumeClaim": {"claimName": claim}}, pod("headless-runner")["volumes"])
                    check("headless-runner", {"HEADLESS_MODEL": INPUTS["runnerModel"],
                                              "HEADLESS_MODEL_PROTOCOL": INPUTS["runnerModelProtocol"],
                                              "HEADLESS_MODEL_BASE_URL": f"{models}/api/v1"}, runner_keys)
                    if stage < 4:
                        self.assertFalse(any(key.startswith("HEADLESS_DIFFERENTLY_") for key in env("headless-runner")))
                if stage >= 3:
                    self.assertEqual(set(stack["parts"]["workbot"]["secrets"]["workbot"]["keys"]), {"WORKBOT_SESSION_SECRET"})
                    check("workbot", {"WORKBOT_PUBLIC_URL": workbot, "WORKBOT_RUNNER_URL": "http://openwork-headless-runner:8795"}, {
                        "WORKBOT_SESSION_SECRET": ("workbot", "WORKBOT_SESSION_SECRET"),
                        "WORKBOT_RUNNER_TOKEN": ("runner", "HEADLESS_API_TOKEN"),
                    })
                    check("den-api", {"DEN_WORKBOT_URL": workbot})
                if stage == 4:
                    self.assertEqual(stack["parts"]["computers"]["secrets"]["computers"]["keys"], {
                        "HEADLESS_DIFFERENTLY_API_KEY": {"need": "sandboxes", "field": "key"},
                    })
                    check("headless-runner", {
                        "HEADLESS_DIFFERENTLY_URL": SANDBOX["url"],
                        "HEADLESS_DIFFERENTLY_PROJECT_ID": SANDBOX["project"],
                        "HEADLESS_DIFFERENTLY_TEMPLATE": SANDBOX["template"],
                        "HEADLESS_DIFFERENTLY_ORGANIZATION_ID": INPUTS["openworkOrganization"],
                    }, {"HEADLESS_DIFFERENTLY_API_KEY": ("computers", "HEADLESS_DIFFERENTLY_API_KEY")})


if __name__ == "__main__":
    unittest.main()
