"""Regression tests using only fictional reports and simulated E2E jobs."""

import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parent.parent
SUMMARY = ROOT / "scripts/e2e-summary.py"
PASS = '<testsuite tests="1" failures="0" errors="0" skipped="0"><testcase name="example"/></testsuite>'
FAIL = '<testsuite errors="0" failures="1" tests="1"><testcase name="sensitive-name" classname="suite"><failure message="sensitive-message">sensitive-trace</failure></testcase></testsuite>'
SKIP = '<testsuite tests="1" skipped="1"><testcase name="example"><skipped/></testcase></testsuite>'
ZERO = '<testsuite tests="0" failures="0" errors="0" skipped="0"/>'


class IsolationTests(unittest.TestCase):
    def test_full_specs_do_not_redirect_to_shared_preview(self):
        for path in (ROOT / "web/e2e/specs").glob("*.spec.ts"):
            for line in path.read_text(encoding="utf-8").splitlines():
                if "localhost:5173" in line:
                    self.assertIn("PLAYWRIGHT_BASE_URL", line, path.name)

    def test_ci_storage_is_ephemeral_and_local_to_ui_job(self):
        workflow = (ROOT / ".github/workflows/e2e.yml").read_text(encoding="utf-8")
        ui = workflow.split("  layer-b:\n")[1].split("\n  summary:")[0]
        self.assertIn("minio/minio@sha256:", ui)
        self.assertIn("MINIO_ENDPOINT: 127.0.0.1", ui)
        self.assertIn("127.0.0.1:39000:9000", ui)
        self.assertIn("minio/health/ready", ui)


class SummaryTests(unittest.TestCase):
    def summarize(self, a=PASS, b=PASS, a_status="success", b_status="success"):
        with tempfile.TemporaryDirectory(dir=ROOT) as directory:
            folder = Path(directory)
            reports = [folder / "a.xml", folder / "b.xml"]
            for report, xml in zip(reports, (a, b)):
                if xml is not None:
                    report.write_text(xml, encoding="utf-8")
            output = folder / "summary.md"
            output.write_text("stale summary", encoding="utf-8")
            result = subprocess.run([
                sys.executable, str(SUMMARY),
                "--layer-a-report", str(reports[0]), "--layer-a-status", a_status,
                "--layer-b-report", str(reports[1]), "--layer-b-status", b_status,
                "--output", str(output),
            ], cwd=ROOT, capture_output=True, check=False)
            text = output.read_text(encoding="utf-8")
            self.assertNotIn("stale summary", text)
            return result.returncode, text

    def test_both_pass(self):
        code, report = self.summarize()
        self.assertEqual(code, 0)
        self.assertIn("层A 与 层B 全部通过", report)
        self.assertIn("| 层A API | 1 | 1 | 0 | 0 | 0 |", report)

    def test_missing_is_unverified(self):
        code, report = self.summarize(b=None)
        self.assertNotEqual(code, 0)
        self.assertIn("未验证：层B UI", report)
        self.assertIn("| 层B UI | — | — | — | — | — | 缺少本次报告", report)
        self.assertNotIn("层A 与 层B 全部通过", report)

    def test_malformed_or_inconsistent_is_unverified(self):
        for bad in ('<testsuite>', '<unexpected/>',
                    '<testsuite tests="1"/>',
                    '<testsuite tests="1" skipped="0"><testcase><skipped/></testcase></testsuite>'):
            with self.subTest(bad=bad):
                code, report = self.summarize(b=bad)
                self.assertNotEqual(code, 0)
                self.assertIn("未验证：层B UI", report)
                self.assertNotIn("层A 与 层B 全部通过", report)

    def test_zero_or_all_skipped_is_unverified(self):
        for xml, reason in ((ZERO, "零用例"), (SKIP, "所有用例跳过")):
            with self.subTest(xml=xml):
                code, report = self.summarize(a=xml)
                self.assertNotEqual(code, 0)
                self.assertIn("未验证：层A API", report)
                self.assertIn(reason, report)
                self.assertNotIn("层A 与 层B 全部通过", report)

    def test_reordered_attributes_and_sensitive_details(self):
        code, report = self.summarize(b=FAIL)
        self.assertNotEqual(code, 0)
        self.assertIn("测试失败：层B UI", report)
        self.assertIn("| 层B UI | 1 | 1 | 1 | 0 | 0 |", report)
        self.assertNotIn("层A 与 层B 全部通过", report)
        self.assertNotIn("sensitive", report)

    def test_error_and_missing_failure_details(self):
        for xml in (
            '<testsuite tests="1" errors="1"><testcase><error /></testcase></testsuite>',
            '<testsuite tests="1" failures="1"/>',
            '<testsuite tests="1" failures="0"><testcase><failure /></testcase></testsuite>',
        ):
            with self.subTest(xml=xml):
                code, report = self.summarize(a=xml)
                self.assertNotEqual(code, 0)
                self.assertIn("测试失败：层A API", report)

    def test_job_failure_overrides_passing_report(self):
        code, report = self.summarize(a_status="failure", b_status="skipped", b=None)
        self.assertNotEqual(code, 0)
        self.assertIn("测试失败：层A API", report)
        self.assertIn("作业失败", report)
        self.assertIn("未验证：层B UI", report)
        self.assertNotIn("层A 与 层B 全部通过", report)

    def test_cancelled_skipped_or_unknown_cannot_pass(self):
        for status in ("cancelled", "skipped", "unknown"):
            with self.subTest(status=status):
                code, report = self.summarize(a_status=status)
                self.assertNotEqual(code, 0)
                self.assertIn("未验证：层A API", report)

    def test_nested_suites_and_partial_skips(self):
        xml = f'<testsuites tests="2" skipped="1"><testsuite tests="2" skipped="1">{PASS}{SKIP}</testsuite></testsuites>'
        code, report = self.summarize(a=xml)
        self.assertEqual(code, 0)
        self.assertIn("| 层A API | 2 | 1 | 0 | 0 | 1 |", report)
        self.assertIn("跳过项未验证：层A API", report)
        self.assertNotIn("层A 与 层B 全部通过", report)


@unittest.skipUnless(shutil.which("node"), "Requires Node")
class PlaywrightConfigTests(unittest.TestCase):
    def config_fixture(self, *, local=True, base_url="http://127.0.0.1:35173", prepare="0", manual=False):
        with tempfile.TemporaryDirectory(dir=ROOT) as directory:
            folder = Path(directory)
            module = folder / "node_modules/@playwright/test"
            module.mkdir(parents=True)
            (module / "package.json").write_text(
                '{"type":"module","exports":"./index.js"}', encoding="utf-8")
            (module / "index.js").write_text(
                'export const defineConfig = value => value; export const devices = {};', encoding="utf-8")
            web = folder / "web"
            web.mkdir()
            shutil.copy(ROOT / "web/playwright.config.ts", web / "playwright.config.mjs")
            env = dict(
                os.environ, CI="" if local else "true",
                HRM_E2E_LOCAL="1" if local and not manual else "",
                DATABASE_URL="fictional-disposable",
                E2E_EXTERNAL_DATABASE_DISPOSABLE="I_ACKNOWLEDGE_THIS_EXTERNAL_E2E_DATABASE_IS_DISPOSABLE",
                E2E_UI_DEPENDENCIES_ISOLATED="1", MINIO_ENDPOINT="127.0.0.1",
                PLAYWRIGHT_BASE_URL=base_url, PLAYWRIGHT_API_BASE_URL="http://127.0.0.1:33000/api/v1",
                PLAYWRIGHT_PREPARE_ACCEPTANCE_DATA=prepare,
            )
            return subprocess.run([
                shutil.which("node"), "--input-type=module", "-e",
                """
                import assert from 'node:assert/strict';
                import path from 'node:path';
                import config from './web/playwright.config.mjs';
                assert.equal(config.use.baseURL, process.env.PLAYWRIGHT_BASE_URL);
                assert.equal(config.reporter[0][1].outputFolder, path.resolve('web/playwright-report/html'));
                assert.equal(config.reporter[1][1].outputFile, path.resolve('web/playwright-report/results.xml'));
                if (process.env.HRM_E2E_LOCAL === '1') {
                  const [api, web] = config.webServer;
                  assert.equal(api.port, 33000);
                  assert.equal(api.reuseExistingServer, false);
                  assert.equal(api.cwd, path.resolve('api'));
                  assert.equal(web.port, 35173);
                  assert.equal(web.reuseExistingServer, false);
                  assert.match(web.command, /--host 127[.]0[.]0[.]1.*--strictPort/);
                  assert.equal(web.env.VITE_DEV_PROXY_TARGET, 'http://127.0.0.1:33000');
                  assert.equal(web.env.VITE_API_BASE_URL, '');
                } else {
                  assert.equal(config.webServer, undefined);
                }
                """,
            ], cwd=folder, env=env, capture_output=True, check=False)

    def test_local_servers_are_dedicated(self):
        result = self.config_fixture()
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors="replace"))

    def test_ci_uses_explicit_job_servers(self):
        result = self.config_fixture(local=False)
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors="replace"))

    def test_explicit_manual_loopback_does_not_start_services(self):
        result = self.config_fixture(manual=True, base_url="http://localhost:4196")
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors="replace"))
        for url in ("http://127.0.0.1:5173", "http://localhost:5174", "https://example.org:4196"):
            self.assertNotEqual(self.config_fixture(manual=True, base_url=url).returncode, 0)

    def test_shared_port_or_data_preparation_are_rejected(self):
        for args in ({"base_url": "http://localhost:5173"}, {"prepare": "1"}):
            with self.subTest(args=args):
                result = self.config_fixture(**args)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(b"isolated test endpoints", result.stderr)


def shell_path():
    if os.name == "nt":
        # Avoid the Windows Subsystem for Linux launcher. Use an explicit Git Bash.
        git_bash = Path(os.environ.get("ProgramFiles", "")) / "Git/bin/bash.exe"
        return str(git_bash) if git_bash.is_file() else None
    return shutil.which("bash")


@unittest.skipUnless(shell_path(), "Requires Bash")
class LocalRunnerTests(unittest.TestCase):
    def run_fixture(self, a_exit=0, b_exit=0, a_report=True, b_report=True,
                    external=True, confirmed=True, ui_ready=True, pg_ready=True, keep_db=False):
        with tempfile.TemporaryDirectory(dir=ROOT) as directory:
            folder = Path(directory)
            for name in ("scripts", "api/test-reports", "web/playwright-report", "e2e-report/layer-a",
                         "e2e-report/layer-b", "bin"):
                (folder / name).mkdir(parents=True)
            for script in ("e2e-full.sh", "e2e-summary.py"):
                shutil.copy(ROOT / "scripts" / script, folder / "scripts" / script)
            (folder / "fixture.xml").write_text(PASS, encoding="utf-8")
            # Deliberately install stale passing reports at both input and staging paths.
            for name in ("api/test-reports/junit-e2e.xml", "web/playwright-report/results.xml",
                         "e2e-report/layer-a/junit-e2e.xml", "e2e-report/layer-b/results.xml"):
                (folder / name).write_text(PASS, encoding="utf-8")
            (folder / "e2e-report/summary.md").write_text("stale summary", encoding="utf-8")

            commands = {
                "npm": '''#!/bin/bash
if [ "$*" = "run test:e2e" ]; then
  echo api >> ../calls
  [ "$E2E_EXTERNAL_DATABASE_DISPOSABLE" = I_ACKNOWLEDGE_THIS_EXTERNAL_E2E_DATABASE_IS_DISPOSABLE ] || exit 97
  if [ "$EXTERNAL" = 0 ]; then
    [[ "$DATABASE_URL" = postgresql://postgres:*@127.0.0.1:25432/hrm_e2e?schema=public ]] || exit 97
  fi
  if [ "$A_REPORT" = 1 ]; then cp ../fixture.xml test-reports/junit-e2e.xml; fi
  exit "$A_EXIT"
fi
exit 99
''',
                "npx": '''#!/bin/bash
if [ "$*" = "playwright test" ]; then
  echo ui >> ../calls
  [ "$PLAYWRIGHT_PREPARE_ACCEPTANCE_DATA" = 0 ] || exit 97
  [ "$PLAYWRIGHT_BASE_URL" = http://127.0.0.1:35173 ] || exit 97
  [ "$PLAYWRIGHT_API_BASE_URL" = http://127.0.0.1:33000/api/v1 ] || exit 97
  [ "$VITE_DEV_PROXY_TARGET" = http://127.0.0.1:33000 ] || exit 97
  [ "$HRM_E2E_LOCAL" = 1 ] || exit 97
  if [ "$B_REPORT" = 1 ]; then cp ../fixture.xml playwright-report/results.xml; fi
  exit "$B_EXIT"
fi
if [ "$*" = "ts-node prisma/seed-e2e-playwright.ts" ]; then echo seed >> ../calls; exit 0; fi
if [ "$*" = "playwright install chromium" ]; then exit 0; fi
exit 99
''',
                "docker": '''#!/bin/bash
[ "$EXTERNAL" = 0 ] || { echo unexpected-docker >&2; exit 99; }
id="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
case "$1" in
  run)
    [ "$*" = "run --rm -d -e POSTGRES_PASSWORD -e POSTGRES_DB=hrm_e2e -p 127.0.0.1::5432 postgres:15-alpine" ] || exit 99
    echo "$id"; echo run >> "$FIXTURE_ROOT/calls" ;;
  inspect) [ "$4" = "$id" ] || exit 99; echo "$id" ;;
  port) [ "$2" = "$id" ] || exit 99; echo 127.0.0.1:25432 ;;
  exec) [ "$2" = "$id" ] || exit 99; [ "$PG_READY" = 1 ] ;;
  rm) [ "$*" = "rm -f $id" ] || exit 99; echo rm >> "$FIXTURE_ROOT/calls" ;;
  *) echo unexpected-docker >&2; exit 99 ;;
esac
''',
                "sleep": "#!/bin/bash\nexit 0\n",
                "python3": '#!/bin/bash\nexec "' + Path(sys.executable).as_posix() + '" "$@"\n',
            }
            for name, command in commands.items():
                executable = folder / "bin" / name
                executable.write_text(command, encoding="utf-8", newline="\n")
                executable.chmod(0o755)
            env = dict(
                os.environ, DATABASE_URL="fictional-disposable" if external else "",
                KEEP_DB=str(int(keep_db)) if keep_db else "",
                E2E_EXTERNAL_DATABASE_DISPOSABLE=("I_ACKNOWLEDGE_THIS_EXTERNAL_E2E_DATABASE_IS_DISPOSABLE"
                                                  if confirmed else ""),
                EXTERNAL=str(int(external)), PG_READY=str(int(pg_ready)),
                DOCKER_HOST="unix:///fake/docker.sock", DOCKER_CONTEXT="",
                FIXTURE_ROOT=folder.as_posix(),
                E2E_UI_DEPENDENCIES_ISOLATED="1" if ui_ready else "",
                E2E_UI_MINIO_ENDPOINT="127.0.0.1", E2E_UI_MINIO_PORT="29000",
                E2E_UI_MINIO_ACCESS_KEY="fake-access", E2E_UI_MINIO_SECRET_KEY="fake-secret",
                E2E_UI_MINIO_BUCKET="fictional", E2E_UI_REDIS_URL="",
                A_EXIT=str(a_exit), B_EXIT=str(b_exit),
                A_REPORT=str(int(a_report)), B_REPORT=str(int(b_report)),
                PLAYWRIGHT_PREPARE_ACCEPTANCE_DATA="1", PLAYWRIGHT_BASE_URL="http://localhost:5173",
                PLAYWRIGHT_API_BASE_URL="http://localhost:3000/api/v1",
            )
            # Invoke Bash with an isolated PATH prefix pointing only at these stubs.
            result = subprocess.run([
                shell_path(), "-c", 'export PATH="$PWD/bin:$PATH"; bash scripts/e2e-full.sh',
            ], cwd=folder, env=env, capture_output=True, check=False, timeout=30)
            self.assertNotIn(b"unexpected-docker", result.stderr)
            output = (folder / "e2e-report/summary.md").read_text(encoding="utf-8")
            self.assertNotIn("stale summary", output)
            calls_file = folder / "calls"
            self.calls = calls_file.read_text(encoding="utf-8").splitlines() if calls_file.exists() else []
            return result.returncode, output

    def test_unconfirmed_external_database_is_rejected_before_migration(self):
        code, report = self.run_fixture(confirmed=False)
        self.assertNotEqual(code, 0)
        self.assertEqual(self.calls, [])
        self.assertIn("未验证：层B UI", report)

    def test_no_ui_dependencies_keeps_a_and_reports_b_unverified(self):
        code, report = self.run_fixture(ui_ready=False)
        self.assertNotEqual(code, 0)
        self.assertEqual(self.calls, ["api"])
        self.assertIn("未验证：层B UI", report)

    def test_fresh_owned_database_is_used_then_removed_by_id(self):
        code, report = self.run_fixture(external=False, confirmed=False)
        self.assertEqual(code, 0)
        self.assertEqual(self.calls, ["run", "api", "seed", "ui", "rm"])

    def test_unready_owned_database_is_removed_without_migration(self):
        code, report = self.run_fixture(external=False, pg_ready=False, confirmed=False)
        self.assertNotEqual(code, 0)
        self.assertEqual(self.calls, ["run", "rm"])
        self.assertIn("测试失败：层A API", report)

    def test_keep_db_preserves_only_current_container(self):
        code, report = self.run_fixture(external=False, keep_db=True, confirmed=False)
        self.assertEqual(code, 0)
        self.assertEqual(self.calls, ["run", "api", "seed", "ui"])

    def test_fresh_reports_pass(self):
        code, report = self.run_fixture()
        self.assertEqual(code, 0)
        self.assertIn("层A 与 层B 全部通过", report)

    def test_early_api_failure_generates_report_without_using_old_xml(self):
        code, report = self.run_fixture(a_exit=8, a_report=False)
        self.assertEqual(code, 8)
        self.assertIn("测试失败：层A API", report)
        self.assertIn("未验证：层B UI", report)
        self.assertIn("缺少本次报告", report)

    def test_ui_failure_generates_report_even_with_passing_xml(self):
        code, report = self.run_fixture(b_exit=9)
        self.assertEqual(code, 9)
        self.assertIn("测试失败：层B UI", report)

    def test_missing_new_report_cannot_use_previous_run(self):
        code, report = self.run_fixture(b_report=False)
        self.assertNotEqual(code, 0)
        self.assertIn("未验证：层B UI", report)
        self.assertIn("缺少本次报告", report)


if __name__ == "__main__":
    unittest.main()
