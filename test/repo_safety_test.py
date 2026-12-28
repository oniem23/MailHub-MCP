"""Локальные проверки запрета секретных файлов без чтения их содержимого."""
import importlib.util
import io
import subprocess
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("forbid_sensitive_files", ROOT / ".repo-safety/scripts/forbid_sensitive_files.py")
assert SPEC and SPEC.loader
HELPER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(HELPER)


class SensitiveFileGateTests(unittest.TestCase):
    def run_gate(self, names):
        output = io.StringIO()
        with patch.object(HELPER.subprocess, "check_output", return_value="\0".join(names)), patch("sys.argv", ["gate", "--all"]), redirect_stdout(output):
            result = HELPER.main()
        return result, output.getvalue()

    def test_denies_credential_variants_consistent_with_config(self):
        for name in ["credentials.json", "credentials-personal.json", "credentials_backup.json", "nested/credentialsWork.json"]:
            with self.subTest(name=name):
                result, _ = self.run_gate([name])
                self.assertEqual(result, 1)

    def test_preserves_unusual_git_paths_without_quoted_output_bypass(self):
        names = ["почта/.env", "folder\nwith-newline/credentials-personal.json"]
        result, _ = self.run_gate(names)
        self.assertEqual(result, 1)
        with patch.object(HELPER.subprocess, "check_output", return_value="\0".join(names) + "\0") as command:
            self.assertEqual(HELPER.git_files(True), names)
            self.assertIn("-z", command.call_args.args[0])

    def test_keeps_documented_examples_allowed(self):
        result, _ = self.run_gate([".env.example", "credentials.example.json", "example.credentials.json", "src/server.ts"])
        self.assertEqual(result, 0)

    def test_fails_closed_when_git_enumeration_fails(self):
        for error in [OSError("sensitive diagnostic"), subprocess.CalledProcessError(1, "git", stderr="sensitive diagnostic")]:
            with self.subTest(error=type(error).__name__), patch.object(HELPER.subprocess, "check_output", side_effect=error), patch("sys.argv", ["gate"]), redirect_stdout(io.StringIO()) as output:
                self.assertEqual(HELPER.main(), 2)
                self.assertNotIn("sensitive diagnostic", output.getvalue())


if __name__ == "__main__":
    unittest.main()
