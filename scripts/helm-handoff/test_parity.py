import copy
import json
import unittest

from parity import compare


def resource(kind="ConfigMap", name="private-name", version="v1", **fields):
    return {
        "apiVersion": version,
        "kind": kind,
        "metadata": {"name": name, "namespace": "private-namespace"},
        **fields,
    }


class CompareTests(unittest.TestCase):
    def assert_changes(self, before, after, *categories):
        self.assertEqual(compare(before, after), [{"change": c} for c in sorted(categories)])

    def test_resource_and_mapping_order_do_not_matter(self):
        first = resource(data={"b": "2", "a": "1"})
        second = resource("Service")
        reordered = {**first, "data": {"a": "1", "b": "2"}}
        self.assert_changes([first, second], [second, reordered])
        self.assert_changes([], [])

    def test_add_remove_and_config(self):
        before = [resource("Service"), resource(data={"private-key": "private-old"})]
        after = [resource("ServiceAccount"), resource(data={"private-key": "private-new"})]
        self.assert_changes(before, after, "resource_added", "resource_removed", "config_changed")
        self.assertNotIn("private", json.dumps(compare(before, after)))

    def test_core_secret_changes_never_report_config(self):
        before = resource("Secret", data={"private-key": "cHJpdmF0ZQ=="})
        after = copy.deepcopy(before)
        after["metadata"]["labels"] = {"private-label": "private-value"}
        after["stringData"] = {"private-key": "private-secret"}
        self.assert_changes([before], [after], "secret_changed")
        self.assert_changes([], [after], "resource_added")
        self.assert_changes([before], [copy.deepcopy(before)])
        self.assert_changes(
            [resource("Secret", version="example.invalid/v1", data={})],
            [resource("Secret", version="example.invalid/v1", data={"x": "y"})],
            "config_changed",
        )

    def test_pod_template_and_other_workload_config_are_separate(self):
        before = resource("Deployment", version="apps/v1", spec={
            "replicas": 1,
            "template": {"metadata": {"annotations": {"checksum/config": "private-old"}}},
        })
        after = copy.deepcopy(before)
        after["spec"]["template"]["metadata"]["annotations"]["checksum/config"] = "private-new"
        self.assert_changes([before], [after], "rollout_changed")
        after["spec"]["replicas"] = 2
        self.assert_changes([before], [after], "rollout_changed", "config_changed")
        self.assertEqual(before["spec"]["replicas"], 1)
        self.assertIn("template", after["spec"])
        after["spec"]["template"] = before["spec"]["template"]
        self.assert_changes([before], [after], "config_changed")

    def test_cronjob_compares_the_nested_pod_template(self):
        before = resource("CronJob", version="batch/v1", spec={
            "schedule": "0 1 * * *",
            "jobTemplate": {"spec": {"template": {"spec": {"restartPolicy": "Never"}}}},
        })
        after = copy.deepcopy(before)
        after["spec"]["jobTemplate"]["spec"]["template"]["spec"]["restartPolicy"] = "OnFailure"
        self.assert_changes([before], [after], "rollout_changed")

    def test_nested_list_order_and_scalar_types_are_significant(self):
        for old, new in ((True, 1), (1, 1.0), (1, "1"), (["a", "b"], ["b", "a"])):
            with self.subTest(old=old, new=new):
                self.assert_changes([resource(spec={"item": old})], [resource(spec={"item": new})], "config_changed")

    def test_identity_uses_namespace_and_group_but_not_api_version(self):
        old = resource("Ingress", version="networking.k8s.io/v1beta1")
        new = resource("Ingress", version="networking.k8s.io/v1")
        self.assert_changes([old], [new], "config_changed")
        with self.assertRaisesRegex(ValueError, "^Duplicate Kubernetes resource identity$"):
            compare([], [old, new])
        new["metadata"]["namespace"] = "other-namespace"
        self.assert_changes([old], [new], "resource_added", "resource_removed")
        self.assert_changes([old, new], [new, old])

    def test_rejects_duplicates_on_either_side_without_leaking_identity(self):
        obj = resource()
        for before, after in (([obj, obj], []), ([], [obj, obj])):
            with self.assertRaisesRegex(ValueError, "^Duplicate Kubernetes resource identity$"):
                compare(before, after)

    def test_rejects_invalid_input_without_leaking_it(self):
        cycle = []
        cycle.append(cycle)
        for invalid in (
            None, {}, (resource(),), [None], [{}], [resource("List", items=[])],
            [resource(metadata={"name": []})], [resource(metadata={"name": ""})],
            [resource(metadata={"name": "ok", "namespace": False})],
            [resource(kind="private kind")], [resource(version="private/")],
            [resource(data={0: "private"})], [resource(data={"x": b"private"})],
            [resource(data={"x": (1,)})], [resource(data={"x": float("nan")})],
            [resource(data={"x": float("inf")})], [resource(data={"x": cycle})],
            [resource("Deployment", version="apps/v1", spec={"template": []})],
        ):
            with self.assertRaisesRegex(ValueError, "^Expected lists of named Kubernetes objects with JSON-compatible values$"):
                compare([resource()], invalid)


if __name__ == "__main__":
    unittest.main()
