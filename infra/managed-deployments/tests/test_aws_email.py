"""Outbound email inputs the AWS runner hands to Terraform; no cloud calls."""
import importlib.util
import os
from pathlib import Path
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("email_runner", ROOT / "aws/runner/runner.py")
runner = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(runner)

BASE = {"AWS_REGION": "us-east-1", "EXPECTED_ACCOUNT_ID": "123456789012"}
SECRET = "arn:aws:secretsmanager:us-east-1:123456789012:secret:smtp-Ab12Cd"
MAIL = {"EMAIL_FROM": "openwork@example.com", "SMTP_HOST": "smtp.example.com"}


class OutboundEmailTests(unittest.TestCase):
    def inputs(self, **values):
        with patch.dict(os.environ, {**BASE, **values}, clear=True), patch.object(runner, "aws") as aws:
            result = runner.email_inputs()
        aws.assert_not_called()
        return result

    def test_email_is_off_unless_configured(self):
        self.assertEqual(self.inputs(), {})
        self.assertEqual(self.inputs(EMAIL_FROM="", SMTP_HOST="", SMTP_PORT="587", SMTP_SECURE="false", SMTP_CREDENTIALS_SECRET_ARN=""), {})

    def test_a_relay_passes_its_settings_and_only_a_credential_reference(self):
        self.assertEqual(self.inputs(**MAIL, SMTP_PORT="465", SMTP_SECURE="true", SMTP_CREDENTIALS_SECRET_ARN=SECRET), {"email": {
            "from": "openwork@example.com", "smtp_host": "smtp.example.com", "smtp_port": 465, "smtp_secure": True, "credentials_secret_arn": SECRET,
        }})
        self.assertEqual(self.inputs(**MAIL)["email"], {
            "from": "openwork@example.com", "smtp_host": "smtp.example.com", "smtp_port": 587, "smtp_secure": False, "credentials_secret_arn": "",
        })

    def test_incomplete_or_foreign_settings_stop_the_run(self):
        for values in (
            {"EMAIL_FROM": "openwork@example.com"},
            {"SMTP_HOST": "smtp.example.com"},
            {"SMTP_CREDENTIALS_SECRET_ARN": SECRET},
            {**MAIL, "EMAIL_FROM": "not-an-address"},
            {**MAIL, "SMTP_HOST": "smtp.example.com/path"},
            {**MAIL, "SMTP_PORT": "0"},
            {**MAIL, "SMTP_PORT": "70000"},
            {**MAIL, "SMTP_CREDENTIALS_SECRET_ARN": SECRET.replace("123456789012", "999999999999")},
            {**MAIL, "SMTP_CREDENTIALS_SECRET_ARN": SECRET + ":password::"},
        ):
            with self.subTest(values=values), self.assertRaises(ValueError):
                self.inputs(**values)


if __name__ == "__main__":
    unittest.main()
