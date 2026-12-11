import io
import json
import subprocess
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest.mock import call, patch

from capture import CaptureError, capture


def result(stdout=b"", returncode=0):
    return subprocess.CompletedProcess([], returncode, stdout)


def status(version=5, state="deployed", last_deployed="2026-01-01T00:00:00Z"):
    return result(json.dumps({
        "version": version,
        "info": {"status": state, "last_deployed": last_deployed},
    }).encode("utf-8"))


class CaptureTests(unittest.TestCase):
    @patch("capture.subprocess.run")
    def test_pins_both_reads_and_checks_latest_status_before_and_after(self, run):
        manifest = b"---\nkind: ConfigMap"
        hooks = b"---\nkind: Job\n---\nkind: Job\n"
        run.side_effect = [status(), result(manifest), result(hooks), status()]

        self.assertEqual(
            capture("demo", "staging", "explicit"),
            (manifest + b"\n" + hooks).decode("utf-8"),
        )
        scope = ["--namespace=staging", "--kube-context=explicit", "--", "demo"]
        options = dict(stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                       stderr=subprocess.DEVNULL, check=False)
        status_call = call(["helm", "status", "--output=json", *scope], **options)
        self.assertEqual(run.call_args_list, [
            status_call,
            call(["helm", "get", "manifest", "--revision=5", *scope], **options),
            call(["helm", "get", "hooks", "--revision=5", *scope], **options),
            status_call,
        ])

    @patch("capture.subprocess.run")
    def test_empty_manifest_or_hooks(self, run):
        yaml = b"---\nkind: Job\n"
        for manifest, hooks in ((yaml, b""), (b"\n", yaml)):
            with self.subTest(manifest=manifest, hooks=hooks):
                run.side_effect = [status(), result(manifest), result(hooks), status()]
                self.assertEqual(capture("demo", "staging", "explicit"), yaml.decode())

    @patch("capture.subprocess.run")
    def test_refuses_changes_during_capture(self, run):
        for after in (status(6), status(5, "superseded"),
                      status(5, last_deployed="2026-01-02T00:00:00Z")):
            with self.subTest(after=after):
                run.side_effect = [status(), result(b"manifest"), result(b"hooks"), after]
                with self.assertRaises(CaptureError):
                    capture("demo", "staging", "explicit")

    @patch("capture.subprocess.run")
    def test_refuses_bad_initial_status_before_reading_yaml(self, run):
        for initial in (status(state="pending-upgrade"), status(version=True),
                        status(version=0), result(b"not JSON"), result(b'{"info":null}')):
            with self.subTest(initial=initial):
                run.reset_mock(side_effect=True)
                run.return_value = initial
                with self.assertRaises(CaptureError):
                    capture("demo", "staging", "explicit")
                run.assert_called_once()

    @patch("capture.subprocess.run")
    def test_requires_nonblank_explicit_scope(self, run):
        for args in (("", "staging", "explicit"), ("demo", " ", "explicit"),
                     ("demo", "staging", "\t")):
            with self.subTest(args=args), self.assertRaises(CaptureError):
                capture(*args)
        run.assert_not_called()

    @patch("capture.subprocess.run")
    def test_failure_does_not_print_or_include_sensitive_output(self, run):
        for failure in (result(b"private-output", returncode=1),
                        OSError("private-executable-error"), result(b"private-\xff")):
            with self.subTest(failure=failure):
                run.side_effect = [status(), failure]
                out, err = io.StringIO(), io.StringIO()
                with redirect_stdout(out), redirect_stderr(err):
                    with self.assertRaisesRegex(CaptureError, r"^Helm get manifest failed$"):
                        capture("private-release", "private-namespace", "private-context")
                self.assertEqual(out.getvalue(), "")
                self.assertEqual(err.getvalue(), "")


if __name__ == "__main__":
    unittest.main()
