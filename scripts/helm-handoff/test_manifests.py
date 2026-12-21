import traceback
import unittest

from manifests import load_manifests


def resource(name="sample", api_version="apps/v1", kind="Deployment", namespace=None):
    text = f"apiVersion: {api_version}\nkind: {kind}\nmetadata:\n  name: {name}\n"
    if namespace is not None:
        text += f"  namespace: {namespace}\n"
    return text


class LoadManifestsTests(unittest.TestCase):
    def test_loads_rendered_helm_documents_in_order(self):
        text = (
            "---\n# Empty document\n---\n# Source: sample/templates/deployment.yaml\n"
            + resource(namespace="test")
            + "spec:\n  replicas: 2\n...\n---\n---\n"
            + resource("system:sample", "rbac.authorization.k8s.io/v1", "ClusterRole")
            + "---\n"
        )
        self.assertEqual(
            load_manifests(text),
            [
                {
                    "apiVersion": "apps/v1",
                    "kind": "Deployment",
                    "metadata": {"name": "sample", "namespace": "test"},
                    "spec": {"replicas": 2},
                },
                {
                    "apiVersion": "rbac.authorization.k8s.io/v1",
                    "kind": "ClusterRole",
                    "metadata": {"name": "system:sample"},
                },
            ],
        )

    def test_rejects_empty_streams(self):
        for text in ("", "  \n# comment\n", "---\n...\n---\n"):
            with self.subTest(text=text), self.assertRaisesRegex(ValueError, "No manifests"):
                load_manifests(text)

    def test_rejects_non_mapping_documents_including_explicit_null(self):
        for text in ("null", "~", "!!null", "- item", "plain", "42", '""'):
            with self.subTest(text=text), self.assertRaisesRegex(ValueError, "must be a mapping"):
                load_manifests(resource() + "---\n" + text)

    def test_rejects_invalid_identities(self):
        for text in (
            "{}",
            "apiVersion: v1\nkind: Pod\nmetadata: []",
            "apiVersion: v1\nkind: Pod\nmetadata: {}",
            resource(name="null"),
            resource(name="123"),
            resource(name='"   "'),
            resource(name="a/b"),
            resource(name=".."),
            resource(api_version="/v1"),
            resource(api_version="apps/"),
            resource(api_version="apps/test/v1"),
            resource(kind='" Deployment "'),
            resource(namespace="null"),
            resource(namespace='""'),
            resource(namespace="invalid.namespace"),
        ):
            with self.subTest(text=text), self.assertRaisesRegex(ValueError, "Invalid manifest identity"):
                load_manifests(text)

    def test_rejects_duplicate_identities_across_versions(self):
        for api_version in ("apps/v1", "apps/v1beta1"):
            with self.subTest(api_version=api_version), self.assertRaisesRegex(ValueError, "Duplicate manifest identity"):
                load_manifests(resource() + "---\n" + resource(api_version=api_version))

    def test_distinguishes_groups_kinds_and_namespaces(self):
        docs = [
            resource(),
            resource(api_version="example.test/v1"),
            resource(kind="StatefulSet"),
            resource(namespace="one"),
            resource(namespace="two"),
            resource(name="another"),
        ]
        self.assertEqual(len(load_manifests("---\n".join(docs))), len(docs))

    def test_rejects_duplicate_mapping_keys_at_any_depth(self):
        for extra in (
            "kind: Service\n",
            "spec:\n  replicas: 1\n  'replicas': 2\n",
            "spec:\n  items: [{name: first, name: second}]\n",
        ):
            with self.subTest(extra=extra), self.assertRaisesRegex(ValueError, "Duplicate YAML mapping key"):
                load_manifests(resource() + extra)

    def test_rejects_yaml_aliases_including_cycles(self):
        for extra in (
            "spec: *missing\n",
            "spec: &cycle {item: *cycle}\n",
            "spec:\n  first: &input data\n  second: *input\n",
            "spec:\n  first: &input {key: value}\n  second: {<<: *input}\n",
        ):
            with self.subTest(extra=extra), self.assertRaisesRegex(ValueError, "YAML aliases"):
                load_manifests(resource() + extra)

    def test_does_not_confuse_alias_syntax_inside_strings_for_aliases(self):
        text = resource() + 'spec:\n  pattern: "*literal"\n'
        self.assertEqual(load_manifests(text)[0]["spec"]["pattern"], "*literal")

    def test_errors_do_not_include_input_or_chained_yaml_diagnostics(self):
        private = "fake-secret-for-test"
        for extra in (
            f"spec: [{private}\n",
            f"spec: !!python/object:{private} {{}}\n",
            "spec: 2000-99-99\n",
            f"spec: {{{private}: x, {private}: y}}\n",
            f"spec: *{private}\n",
        ):
            with self.subTest(extra=extra), self.assertRaises(ValueError) as caught:
                load_manifests(resource() + extra)
            self.assertIsNone(caught.exception.__context__)
            error = caught.exception
            formatted = traceback.format_exception(type(error), error, error.__traceback__)
            self.assertNotIn(private, "".join(formatted))


if __name__ == "__main__":
    unittest.main()
