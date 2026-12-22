"""Lightweight regression tests for the MacBox SDLC harness (stdlib unittest)."""

import contextlib
import importlib.util
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock


SCRIPT = Path(__file__).with_name("harness.py")
SPEC = importlib.util.spec_from_file_location("macbox_sdlc_harness", SCRIPT)
harness = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(harness)


def write_file(root: Path, rel: str, content: str) -> Path:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    return path


class FixtureMixin:
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)
        self.cfg = harness.load_config()

    def add_swift(self):
        write_file(self.root, "MacBox.xcodeproj/project.pbxproj", "// fixture project\n")
        write_file(self.root, "Packages/MacBoxCore/Package.swift", "// fixture package\n")
        write_file(self.root, "MacBox/DefaultSources.json", "{}\n")
        write_file(self.root, "scripts/run_ui_tests.sh", "#!/usr/bin/env bash\nexit 0\n")
        write_file(self.root, "scripts/real_source_matrix.py", "print('fixture')\n")

    def add_electron(self, scripts=None, extra=None):
        pkg = {
            "name": "macbox-desktop",
            "scripts": scripts if scripts is not None else {
                "typecheck": "tsc --noEmit",
                "test": "vitest run",
                "build": "electron-vite build",
                "verify:real": "node real.mjs",
                "test:ui": "node ui.mjs",
                "test:cloud-write": "node cloud.mjs",
            },
        }
        if extra:
            pkg.update(extra)
        write_file(self.root, "desktop/package.json", json.dumps(pkg, indent=2))
        write_file(self.root, "desktop/tsconfig.json", "{}\n")
        return pkg


class DetectionTest(FixtureMixin, unittest.TestCase):
    def test_detects_both_targets_and_auto_selects_both(self):
        self.add_swift()
        self.add_electron()
        detected = harness.detect_targets(self.root, self.cfg)
        self.assertTrue(detected["swift"]["present"])
        self.assertTrue(detected["swift"]["projectPresent"])
        self.assertTrue(detected["swift"]["corePackagePresent"])
        self.assertTrue(detected["electron"]["present"])
        self.assertEqual(harness.select_targets("auto", detected), ["swift", "electron"])
        self.assertEqual(harness.select_targets("both", detected), ["swift", "electron"])

    def test_current_style_swift_only_root_marks_electron_absent(self):
        self.add_swift()
        detected = harness.detect_targets(self.root, self.cfg)
        self.assertTrue(detected["swift"]["present"])
        self.assertFalse(detected["electron"]["present"])
        self.assertEqual(harness.select_targets("auto", detected), ["swift"])
        report = harness.compute_preflight(self.root, self.cfg, "auto")
        text = harness.render_preflight(report)
        self.assertIn("desktop/package.json not found", text)
        self.assertIn("not a pass", text)

    def test_electron_only_root_marks_swift_absent(self):
        self.add_electron()
        detected = harness.detect_targets(self.root, self.cfg)
        self.assertFalse(detected["swift"]["present"])
        self.assertTrue(detected["electron"]["present"])
        self.assertEqual(harness.select_targets("auto", detected), ["electron"])

    def test_invalid_package_json_is_reported(self):
        write_file(self.root, "desktop/package.json", "{not json")
        detected = harness.detect_targets(self.root, self.cfg)
        self.assertTrue(detected["electron"]["present"])
        self.assertIsNotNone(detected["electron"]["configError"])

    def test_package_manager_lockfile_detection(self):
        self.add_electron()
        write_file(self.root, "desktop/pnpm-lock.yaml", "lockfileVersion: 9\n")
        self.assertEqual(
            harness.detect_package_manager(self.root / "desktop", self.cfg), "pnpm"
        )

    def test_preflight_electron_present_selected_ready_not_skipped(self):
        self.add_swift()
        self.add_electron()
        report = harness.compute_preflight(self.root, self.cfg, "auto")
        self.assertEqual(report["selectedTargets"], ["swift", "electron"])
        electron = report["targets"]["electron"]
        self.assertTrue(electron["present"])
        self.assertTrue(electron["selected"])
        self.assertEqual(electron["status"], "ready")
        self.assertEqual(electron["note"], "")
        text = harness.render_preflight(report)
        self.assertIn(f"root: {self.root}", text)
        self.assertIn("electron: present [selected; ready] — desktop/package.json", text)
        self.assertNotIn("desktop/package.json not found", text)
        self.assertNotIn("Electron checks/build are skipped", text)
        out = self.root / "github-output.txt"
        harness.write_github_output(str(out), report["targets"])
        self.assertEqual(out.read_text(encoding="utf-8"), "swift=true\nelectron=true\n")

    def test_preflight_electron_missing_stays_explicitly_skipped(self):
        self.add_swift()
        report = harness.compute_preflight(self.root, self.cfg, "auto")
        self.assertEqual(report["selectedTargets"], ["swift"])
        electron = report["targets"]["electron"]
        self.assertFalse(electron["present"])
        self.assertFalse(electron["selected"])
        self.assertEqual(electron["status"], "absent")
        self.assertIn("desktop/package.json not found", electron["note"])
        self.assertIn("not a pass", electron["note"])
        text = harness.render_preflight(report)
        self.assertIn("electron: absent — desktop/package.json not found", text)
        self.assertIn("not a pass", text)
        out = self.root / "github-output.txt"
        harness.write_github_output(str(out), report["targets"])
        self.assertEqual(out.read_text(encoding="utf-8"), "swift=true\nelectron=false\n")

    def test_github_output_booleans(self):
        out = self.root / "github-output.txt"
        harness.write_github_output(str(out), {
            "swift": {"present": True},
            "electron": {"present": False},
        })
        self.assertEqual(out.read_text(encoding="utf-8"), "swift=true\nelectron=false\n")


class WorkflowContractTest(unittest.TestCase):
    def test_workflow_electron_detection_keeps_present_and_missing_paths_distinct(self):
        workflow = (
            Path(__file__).resolve().parents[2] / ".github/workflows/sdlc-harness.yml"
        ).read_text(encoding="utf-8")
        self.assertIn("electron: ${{ steps.preflight.outputs.electron }}", workflow)
        self.assertIn("if: needs.detect.outputs.electron == 'true'", workflow)
        self.assertIn("if: needs.detect.outputs.electron != 'true'", workflow)
        self.assertIn("--target auto", workflow)
        self.assertIn("--target electron", workflow)
        self.assertIn("SKIPPED", workflow)
        self.assertIn("not a pass", workflow)


class EnvironmentTest(unittest.TestCase):
    def test_sanitize_env_strips_live_and_cloud_write_flags(self):
        source = {
            "PATH": "/bin",
            "MACBOX_RUN_LIVE_ALIYUN_TESTS": "1",
            "MACBOX_RUN_LIVE_UC_TESTS": "1",
            "MACBOX_QUARK_TRAILER_ALLOW_NEW_SAVE": "1",
            "MACBOX_RUN_KEYCHAIN_TESTS": "1",
            "MACBOX_STATE_DIR": "/tmp/state",
            "MACBOX_SDLC_CLOUD_WRITE_CONFIRM": "1",
        }
        cleaned = harness.sanitize_env(source)
        self.assertEqual(cleaned["PATH"], "/bin")
        self.assertEqual(cleaned["MACBOX_STATE_DIR"], "/tmp/state")
        self.assertEqual(cleaned["MACBOX_SDLC_CLOUD_WRITE_CONFIRM"], "1")
        for key in (
            "MACBOX_RUN_LIVE_ALIYUN_TESTS",
            "MACBOX_RUN_LIVE_UC_TESTS",
            "MACBOX_QUARK_TRAILER_ALLOW_NEW_SAVE",
            "MACBOX_RUN_KEYCHAIN_TESTS",
        ):
            self.assertNotIn(key, cleaned)

    def test_cloud_write_requires_explicit_confirmation(self):
        args = mock.Mock(
            with_ui=False, with_real_matrix=False, with_full_xcresult=False,
            with_cloud_write=True, package=False,
        )
        cfg = harness.load_config()
        with mock.patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(harness.HarnessError):
                harness.validate_heavy_opts(args, cfg)
        with mock.patch.dict(os.environ, {"MACBOX_SDLC_CLOUD_WRITE_CONFIRM": "1"}, clear=True):
            opts = harness.validate_heavy_opts(args, cfg)
            self.assertTrue(opts["with_cloud_write"])

    def test_full_xcresult_requires_ui(self):
        args = mock.Mock(
            with_ui=False, with_real_matrix=False, with_full_xcresult=True,
            with_cloud_write=False, package=False,
        )
        with self.assertRaises(harness.HarnessError):
            harness.validate_heavy_opts(args, harness.load_config())

    def test_platform_mismatch_is_refused(self):
        host = harness.host_platform()
        other = "windows" if host != "windows" else "macos"
        with self.assertRaises(harness.HarnessError):
            harness.resolve_platform(other)
        self.assertEqual(harness.resolve_platform("auto"), host)

    def test_windows_batch_commands_use_shell_only_on_windows(self):
        def which(name):
            return "C:/nodejs/npm.cmd" if name == "npm" else "C:/nodejs/node.exe"

        with mock.patch.object(harness.os, "name", "nt"), \
             mock.patch.object(harness.shutil, "which", side_effect=which):
            self.assertTrue(harness.windows_needs_shell(["npm", "run", "test"]))
            self.assertFalse(harness.windows_needs_shell(["C:/nodejs/node.exe", "x"]))
        self.assertFalse(harness.windows_needs_shell(["npm", "run", "test"]))
        with mock.patch.object(harness.os, "name", "nt"):
            self.assertTrue(
                harness.windows_needs_shell(["C:/repo/node_modules/.bin/electron.cmd", "."])
            )


class PlanTest(FixtureMixin, unittest.TestCase):
    def electron_steps(self, opts=None, phase="verify"):
        detected = harness.detect_targets(self.root, self.cfg)
        opts = opts or {
            "with_ui": False, "with_real_matrix": False,
            "with_full_xcresult": False, "with_cloud_write": False,
            "package": False,
        }
        return harness.plan_for_target(
            self.root, self.cfg, detected, "electron", harness.host_platform(), phase, opts
        )

    def test_electron_binary_prefers_windows_cmd_shim_when_dist_missing(self):
        self.add_electron()
        cmd_shim = write_file(self.root, "desktop/node_modules/.bin/electron.cmd", "@echo off\n")
        write_file(self.root, "desktop/node_modules/.bin/electron", "#!/bin/sh\n")
        self.assertEqual(harness.find_electron_binary(self.root / "desktop"), cmd_shim)

    def swift_steps(self, opts=None, phase="verify"):
        detected = harness.detect_targets(self.root, self.cfg)
        opts = opts or {
            "with_ui": False, "with_real_matrix": False,
            "with_full_xcresult": False, "with_cloud_write": False,
            "package": False,
        }
        return harness.plan_for_target(
            self.root, self.cfg, detected, "swift", harness.host_platform(), phase, opts
        )

    def test_electron_fast_plan_runs_only_core_steps(self):
        self.add_electron()
        steps = self.electron_steps()
        self.assertEqual([s["name"] for s in steps], ["static", "unit", "build", "smoke"])
        self.assertTrue(all(s["kind"] == "core" for s in steps))
        self.assertFalse(any(s["kind"] == "heavy" for s in steps))
        self.assertEqual(steps[0]["command"][:3], ["npm", "run", "typecheck"])
        self.assertEqual(steps[1]["command"][:3], ["npm", "run", "test"])
        self.assertEqual(steps[2]["command"][:3], ["npm", "run", "build"])
        self.assertEqual(steps[3]["mode"], "smoke_electron")

    def test_electron_heavy_flags_add_opt_in_steps(self):
        self.add_electron()
        opts = {
            "with_ui": True, "with_real_matrix": True,
            "with_full_xcresult": False, "with_cloud_write": True,
            "package": False,
        }
        steps = self.electron_steps(opts)
        names = [s["name"] for s in steps]
        self.assertIn("ui", names)
        self.assertIn("real-matrix", names)
        self.assertIn("cloud-write", names)
        by_name = {s["name"]: s for s in steps}
        self.assertEqual(by_name["ui"]["command"][:3], ["npm", "run", "test:ui"])
        self.assertEqual(by_name["real-matrix"]["command"][:3], ["npm", "run", "verify:real"])
        self.assertEqual(by_name["cloud-write"]["command"][:3], ["npm", "run", "test:cloud-write"])

    def test_electron_missing_heavy_scripts_are_explicitly_skipped(self):
        self.add_electron(scripts={"typecheck": "tsc", "test": "vitest", "build": "vite build"})
        opts = {
            "with_ui": True, "with_real_matrix": True,
            "with_full_xcresult": False, "with_cloud_write": False,
            "package": False,
        }
        steps = self.electron_steps(opts)
        by_name = {s["name"]: s for s in steps}
        self.assertTrue(by_name["ui"]["skip"])
        self.assertIn("skipped", by_name["ui"]["note"])
        self.assertTrue(by_name["real-matrix"]["skip"])
        self.assertFalse(by_name["ui"]["required"])

    def test_electron_typecheck_falls_back_to_tsc(self):
        self.add_electron(scripts={"test": "vitest run", "build": "vite build"})
        steps = self.electron_steps()
        by_name = {s["name"]: s for s in steps}
        self.assertIn("tsc", by_name["static"]["command"])
        self.assertFalse(by_name["static"]["skip"])

    def test_electron_package_opt_in_uses_platform_script(self):
        self.add_electron(scripts={
            "typecheck": "tsc", "test": "vitest", "build": "vite build",
            "package:mac": "electron-builder --mac --dir",
            "package:win": "electron-builder --win",
        })
        opts = {
            "with_ui": False, "with_real_matrix": False,
            "with_full_xcresult": False, "with_cloud_write": False,
            "package": True,
        }
        steps = self.electron_steps(opts, phase="build")
        self.assertEqual([s["name"] for s in steps], ["build", "package"])
        expected = "package:win" if harness.host_platform() == "windows" else "package:mac"
        self.assertEqual(steps[1]["command"][:3], ["npm", "run", expected])
        self.assertEqual(steps[1]["kind"], "heavy")

    def test_swift_fast_plan_runs_only_core_steps(self):
        self.add_swift()
        steps = self.swift_steps()
        self.assertEqual([s["name"] for s in steps], ["static", "unit", "build", "smoke"])
        self.assertTrue(all(s["kind"] == "core" for s in steps))
        self.assertIn("swift test", " ".join(steps[1]["command"]))
        self.assertIn("xcodebuild", steps[2]["command"][0])
        self.assertIn("build", steps[2]["command"])
        self.assertEqual(steps[3]["mode"], "smoke_swift")
        smoke = steps[3]
        self.assertIn("swift_smoke.swift", smoke["smokeScript"])
        self.assertIn("DefaultSources.json", smoke["defaultSources"])
        self.assertIn("MacBoxCore", smoke["coreSources"])
        self.assertIn("MacBox.app", smoke["appPath"])
        self.assertIn("no GUI, Keychain, or network", smoke["note"])

    def test_swift_heavy_flags_are_opt_in_and_map_to_real_commands(self):
        self.add_swift()
        opts = {
            "with_ui": True, "with_real_matrix": True,
            "with_full_xcresult": True, "with_cloud_write": True,
            "package": False,
        }
        with mock.patch.dict(os.environ, {"MACBOX_SDLC_CLOUD_WRITE_CONFIRM": "1"}):
            steps = self.swift_steps(opts)
        by_name = {s["name"]: s for s in steps}
        self.assertIn("run_ui_tests.sh", " ".join(by_name["ui"]["command"]))
        self.assertIn("real_source_matrix.py", " ".join(by_name["real-matrix"]["command"]))
        self.assertIn("QuarkTrailerSaveTests", by_name["cloud-write"]["command"])
        self.assertEqual(by_name["cloud-write"]["env"]["MACBOX_QUARK_TRAILER_ALLOW_NEW_SAVE"], "1")

    def test_swift_ui_without_full_xcresult_does_not_export_bundle(self):
        self.add_swift()
        opts = {
            "with_ui": True, "with_real_matrix": False,
            "with_full_xcresult": False, "with_cloud_write": False,
            "package": False,
        }
        steps = self.swift_steps(opts)
        ui = next(s for s in steps if s["name"] == "ui")
        self.assertIn("xcodebuild", ui["command"][0])
        self.assertIn("test", ui["command"])

    def test_absent_or_unsupported_target_is_skipped_not_failed(self):
        steps = self.electron_steps()
        self.assertEqual(len(steps), 1)
        self.assertTrue(steps[0]["skip"])
        self.assertFalse(steps[0]["required"])
        self.assertIn("not a pass", steps[0]["note"])


class ElectronSmokeTest(FixtureMixin, unittest.TestCase):
    def test_electron_smoke_reads_desktop_state_bootstrap(self):
        self.add_electron()
        write_file(self.root, "desktop/node_modules/electron/dist/electron", "fixture\n")
        rec = harness.Recorder(self.root, self.cfg, "verify", self.root / "out")
        spec = {
            "target": "electron", "name": "smoke", "kind": "core",
            "projectDir": str(self.root / "desktop"),
        }
        process = mock.Mock()
        process.poll.return_value = None

        def fake_popen(_command, **kwargs):
            state_file = Path(kwargs["env"]["MACBOX_STATE_DIR"]) / "desktop-state.json"
            state_file.write_text(json.dumps({"configs": [{"id": "desktop"}]}), encoding="utf-8")
            return process

        with (
            contextlib.redirect_stdout(io.StringIO()),
            mock.patch.object(harness.subprocess, "Popen", side_effect=fake_popen),
            mock.patch.object(harness, "stop_process"),
        ):
            harness.run_smoke_electron(rec, spec, {}, timeout=0.05)

        self.assertEqual(rec.steps[0]["status"], "passed")
        self.assertIn("desktop-state.json bootstrapped", rec.steps[0]["note"])


class StateAndReleaseTest(FixtureMixin, unittest.TestCase):
    def test_state_config_list_accepts_both_apps(self):
        swift_state = self.root / "swift.json"
        swift_state.write_text(json.dumps({"configurations": [{"id": "a"}]}), encoding="utf-8")
        electron_state = self.root / "electron.json"
        electron_state.write_text(json.dumps({"configs": [{"id": "b"}]}), encoding="utf-8")
        empty_state = self.root / "empty.json"
        empty_state.write_text(json.dumps({"configs": []}), encoding="utf-8")
        bad_state = self.root / "bad.json"
        bad_state.write_text("{oops", encoding="utf-8")
        self.assertEqual(harness.read_state_config_list(swift_state), [{"id": "a"}])
        self.assertEqual(harness.read_state_config_list(electron_state), [{"id": "b"}])
        self.assertEqual(harness.read_state_config_list(empty_state), [])
        self.assertIsNone(harness.read_state_config_list(bad_state))

    def test_release_dry_run_executes_nothing_and_plans_no_publish(self):
        self.add_swift()
        before = sorted(str(p) for p in self.root.rglob("*"))
        args = mock.Mock(target="auto", platform="auto")
        plan = harness.release_plan(self.root, self.cfg, args)
        self.assertEqual(plan["mode"], "dry-run")
        self.assertEqual(plan["executedActions"], [])
        for forbidden in ("git push", "git tag", "GitHub Release publish", "cloud-drive writes"):
            self.assertIn(forbidden, plan["refusedActions"])
        self.assertTrue(any("verify" in item for item in plan["wouldDo"]))
        self.assertEqual(sorted(str(p) for p in self.root.rglob("*")), before)

    def test_release_execute_is_refused_without_side_effects(self):
        out = io.StringIO()
        err = io.StringIO()
        before = sorted(str(p) for p in self.root.rglob("*"))
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = harness.main(["release", "--execute", "--root", str(self.root)])
        self.assertEqual(code, harness.EXIT_ERROR)
        self.assertIn("refused", err.getvalue())
        self.assertEqual(sorted(str(p) for p in self.root.rglob("*")), before)


class CliTest(FixtureMixin, unittest.TestCase):
    def test_verify_explicit_absent_target_exits_skipped(self):
        out_dir = self.root / "out"
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            code = harness.main([
                "verify", "--target", "electron", "--root", str(self.root),
                "--output-dir", str(out_dir),
            ])
        self.assertEqual(code, harness.EXIT_SKIPPED)
        report = json.loads((out_dir / "report-verify.json").read_text(encoding="utf-8"))
        self.assertEqual(report["status"], "skipped")
        self.assertEqual(report["steps"][0]["status"], "skipped")
        self.assertIn("not a pass", stdout.getvalue().lower())

    def test_preflight_github_output(self):
        self.add_swift()
        out = self.root / "gh.txt"
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            code = harness.main([
                "preflight", "--root", str(self.root), "--github-output", str(out),
            ])
        self.assertEqual(code, harness.EXIT_OK)
        self.assertEqual(out.read_text(encoding="utf-8"), "swift=true\nelectron=false\n")

    def test_cloud_write_cli_is_refused_without_confirmation_before_running(self):
        self.add_swift()
        out_dir = self.root / "out"
        err = io.StringIO()
        with mock.patch.dict(os.environ, {}, clear=True):
            with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
                code = harness.main([
                    "verify", "--with-cloud-write", "--root", str(self.root),
                    "--output-dir", str(out_dir),
                ])
        self.assertEqual(code, harness.EXIT_ERROR)
        self.assertIn("MACBOX_SDLC_CLOUD_WRITE_CONFIRM", err.getvalue())
        self.assertFalse(out_dir.exists())


class SweepTest(FixtureMixin, unittest.TestCase):
    def make_step(self, name, status="passed", **fields):
        step = {
            "target": "swift",
            "name": name,
            "kind": fields.pop("kind", "core"),
            "required": fields.pop("required", status != "skipped"),
            "status": status,
            "exitCode": fields.pop("exitCode", 0 if status == "passed" else None),
            "log": fields.pop("log", f"logs/swift-{name}.log"),
            "note": fields.pop("note", ""),
        }
        step.update(fields)
        return step

    def make_verify_report(self, steps, status="passed", exit_code=0, **fields):
        counts = {"passed": 0, "failed": 0, "skipped": 0}
        for step in steps:
            counts[step["status"]] = counts.get(step["status"], 0) + 1
        target_status = fields.pop("targetStatus", {
            "swift": "failed" if status == "failed" else ("skipped" if status == "skipped" else "passed")
        })
        report = {
            "schemaVersion": 1,
            "stage": "verify",
            "profile": "fast",
            "root": str(self.root),
            "platform": "macos",
            "git": {"branch": "item-77", "head": "abc123", "dirty": False},
            "startedAt": "2026-01-01T00:00:00+00:00",
            "finishedAt": "2026-01-01T00:00:01+00:00",
            "requestedTarget": "auto",
            "selectedTargets": ["swift"],
            "heavyOptIns": {
                "with_ui": False,
                "with_real_matrix": False,
                "with_full_xcresult": False,
                "with_cloud_write": False,
                "package": False,
            },
            "steps": steps,
            "status": status,
            "exitCode": exit_code,
            "counts": counts,
            "targetStatus": target_status,
            "skippedSteps": [],
            "reportFile": "report-verify.json",
        }
        report.update(fields)
        return report

    def make_release_report(self, mode="dry-run", executed=None, execute_disabled=True):
        return {
            "schemaVersion": 1,
            "stage": "release",
            "mode": mode,
            "executeDisabled": execute_disabled,
            "root": str(self.root),
            "platform": "macos",
            "git": {"branch": "item-77", "head": "abc123", "dirty": False},
            "generatedAt": "2026-01-01T00:00:00+00:00",
            "requestedTarget": "auto",
            "targets": {
                "swift": {"present": True, "selected": True, "note": ""},
                "electron": {"present": False, "selected": False, "note": "desktop/package.json not found"},
            },
            "selectedTargets": ["swift"],
            "wouldDo": ["python3 scripts/sdlc/harness.py verify --target auto --platform macos"],
            "executedActions": [] if executed is None else executed,
            "refusedActions": ["git push", "git tag", "GitHub Release publish", "cloud-drive writes"],
        }

    def write_evidence(self, name, reports, logs=("logs/swift-static.log", "logs/swift-unit.log",
                                                  "logs/swift-build.log", "logs/swift-smoke.log")):
        evidence_dir = self.root / name
        evidence_dir.mkdir(parents=True, exist_ok=True)
        for log in logs:
            write_file(evidence_dir, log, "fixture log\n")
        for filename, report in reports.items():
            write_file(evidence_dir, filename, json.dumps(report, indent=2))
        return evidence_dir

    def passing_steps(self):
        return [
            self.make_step("static"),
            self.make_step("unit"),
            self.make_step("build"),
            self.make_step("smoke"),
        ]

    def test_sweep_all_clear_reuses_local_evidence_without_side_effects(self):
        evidence = self.write_evidence(
            "evidence",
            {
                "report-verify.json": self.make_verify_report(self.passing_steps()),
                "report-release.json": self.make_release_report(),
            },
        )
        before = sorted(str(p) for p in evidence.rglob("*"))
        out_dir = self.root / "sweep-out"
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            code = harness.main([
                "sweep", "--root", str(self.root),
                "--evidence-dir", str(evidence),
                "--output-dir", str(out_dir),
            ])
        self.assertEqual(code, harness.EXIT_OK)
        digest = (out_dir / "digest-sweep.md").read_text(encoding="utf-8")
        self.assertIn("Verdict: **All clear**", digest)
        self.assertIn("No external production traces", digest)
        self.assertIn("no Langfuse/Grok integration", digest)
        self.assertIn(
            f"candidate=item-77@abc123 dirty=no root={self.root}", digest
        )
        report = json.loads((out_dir / "report-sweep.json").read_text(encoding="utf-8"))
        self.assertEqual(report["status"], "all_clear")
        self.assertEqual(report["reportsReviewed"], 2)
        self.assertEqual(report["issues"], [])
        self.assertEqual(report["grayAreas"], [])
        self.assertFalse(report["externalTraces"])
        self.assertEqual(report["sideEffects"], [])
        verify_trace = next(t for t in report["traces"] if t["stage"] == "verify")
        self.assertEqual(len(verify_trace["steps"]), 4)
        self.assertEqual(sorted(str(p) for p in evidence.rglob("*")), before)

    def test_review_is_an_alias_for_sweep(self):
        evidence = self.write_evidence(
            "evidence",
            {"report-verify.json": self.make_verify_report(self.passing_steps())},
        )
        out_dir = self.root / "review-out"
        with contextlib.redirect_stdout(io.StringIO()):
            code = harness.main([
                "review", "--root", str(self.root),
                "--evidence-dir", str(evidence),
                "--output-dir", str(out_dir),
            ])
        self.assertEqual(code, harness.EXIT_OK)
        self.assertTrue((out_dir / "digest-sweep.md").is_file())
        report = json.loads((out_dir / "report-sweep.json").read_text(encoding="utf-8"))
        self.assertEqual(report["status"], "all_clear")

    def test_sweep_flags_skip_as_pass_and_caps_clear_issues_at_three(self):
        bad_skip = self.make_verify_report(
            self.passing_steps() + [self.make_step("optional", status="skipped", required=False, log="")],
            status="passed",
        )
        bad_release = self.make_release_report(mode="execute", executed=["git push"], execute_disabled=False)
        bad_verify = self.make_verify_report(
            [self.make_step("smoke", status="failed", exitCode=1, note="test assertion failed")],
            status="failed", exit_code=1,
        )
        bad_other = self.make_verify_report(
            [self.make_step("static", log="logs/missing.log")],
            status="passed",
        )
        evidence = self.write_evidence(
            "evidence",
            {
                "report-release.json": bad_release,
                "report-verify-a.json": bad_skip,
                "report-verify-b.json": bad_verify,
                "report-verify-c.json": bad_other,
            },
        )
        out_dir = self.root / "sweep-out"
        with contextlib.redirect_stdout(io.StringIO()):
            code = harness.main([
                "sweep", "--root", str(self.root),
                "--evidence-dir", str(evidence),
                "--output-dir", str(out_dir),
            ])
        self.assertEqual(code, harness.EXIT_FAILED)
        report = json.loads((out_dir / "report-sweep.json").read_text(encoding="utf-8"))
        self.assertEqual(report["status"], "issues_found")
        self.assertEqual(len(report["issues"]), 3)
        self.assertGreater(report["additionalClearIssueCount"], 0)
        self.assertGreater(report["counts"]["clearIssueCount"], 3)
        kinds = {issue["kind"] for issue in report["issues"]}
        self.assertIn("release-boundary", kinds)
        self.assertIn("skip-as-pass", kinds)
        self.assertTrue(all(issue["evidencePaths"] for issue in report["issues"]))
        digest = (out_dir / "digest-sweep.md").read_text(encoding="utf-8")
        self.assertNotIn("Verdict: **All clear**", digest)
        self.assertIn("additional clear issue(s) omitted", digest)

    def test_sweep_release_execute_is_a_clear_issue(self):
        evidence = self.write_evidence(
            "evidence",
            {"report-release.json": self.make_release_report(
                mode="execute", executed=["git tag", "cloud-drive writes"], execute_disabled=False
            )},
        )
        out_dir = self.root / "sweep-out"
        with contextlib.redirect_stdout(io.StringIO()):
            code = harness.main([
                "sweep", "--root", str(self.root),
                "--evidence-dir", str(evidence),
                "--output-dir", str(out_dir),
            ])
        self.assertEqual(code, harness.EXIT_FAILED)
        report = json.loads((out_dir / "report-sweep.json").read_text(encoding="utf-8"))
        self.assertTrue(all(issue["kind"] == "release-boundary" for issue in report["issues"]))
        self.assertEqual(report["sideEffects"], [])

    def test_sweep_gray_areas_wait_for_owner_and_cap_examples(self):
        skipped = [
            self.make_step(f"optional-{i}", status="skipped", required=False, log="",
                           note=f"heavy opt-in absent {i}")
            for i in range(4)
        ]
        with_skips = self.make_verify_report(
            [self.make_step("smoke")] + skipped,
            status="passed_with_skips",
            heavyOptIns={
                "with_ui": True,
                "with_real_matrix": False,
                "with_full_xcresult": False,
                "with_cloud_write": False,
                "package": False,
            },
        )
        env_blocked = self.make_verify_report(
            [self.make_step(
                "toolchain", status="failed", exitCode=127,
                note="required check unavailable: missing required tool(s): xcodebuild",
            )],
            status="failed", exit_code=1,
        )
        evidence = self.write_evidence(
            "evidence",
            {
                "report-verify-a.json": with_skips,
                "report-verify-b.json": env_blocked,
            },
            logs=("logs/swift-smoke.log", "logs/swift-toolchain.log"),
        )
        out_dir = self.root / "sweep-out"
        with contextlib.redirect_stdout(io.StringIO()):
            code = harness.main([
                "sweep", "--root", str(self.root),
                "--evidence-dir", str(evidence),
                "--output-dir", str(out_dir),
            ])
        self.assertEqual(code, harness.EXIT_OK)
        report = json.loads((out_dir / "report-sweep.json").read_text(encoding="utf-8"))
        self.assertEqual(report["status"], "needs_owner_review")
        self.assertEqual(report["issues"], [])
        self.assertEqual(len(report["grayAreas"]), 3)
        skipped_area = next(area for area in report["grayAreas"] if area["id"] == "skipped-steps")
        self.assertEqual(len(skipped_area["examples"]), 3)
        self.assertTrue(all(ex["evidencePaths"] for area in report["grayAreas"] for ex in area["examples"]))
        digest = (out_dir / "digest-sweep.md").read_text(encoding="utf-8")
        self.assertNotIn("Verdict: **All clear**", digest)
        self.assertIn("need owner judgment", digest)
        self.assertIn("no action taken", digest)

    def test_sweep_missing_log_and_missing_smoke_are_clear_issues(self):
        report = self.make_verify_report(
            [self.make_step("static", log="logs/missing.log")],
            status="passed",
        )
        evidence = self.write_evidence(
            "evidence",
            {"report-verify.json": report},
            logs=("logs/swift-smoke.log",),
        )
        out_dir = self.root / "sweep-out"
        with contextlib.redirect_stdout(io.StringIO()):
            code = harness.main([
                "sweep", "--root", str(self.root),
                "--evidence-dir", str(evidence),
                "--output-dir", str(out_dir),
            ])
        self.assertEqual(code, harness.EXIT_FAILED)
        report = json.loads((out_dir / "report-sweep.json").read_text(encoding="utf-8"))
        kinds = {issue["kind"] for issue in report["issues"]}
        self.assertIn("missing-evidence-log", kinds)
        self.assertIn("missing-real-smoke", kinds)

    def test_sweep_flags_missing_candidate_metadata(self):
        report = self.make_verify_report(self.passing_steps())
        report.pop("root")
        report.pop("git")
        evidence = self.write_evidence(
            "evidence",
            {"report-verify.json": report},
        )
        out_dir = self.root / "sweep-out"
        with contextlib.redirect_stdout(io.StringIO()):
            code = harness.main([
                "sweep", "--root", str(self.root),
                "--evidence-dir", str(evidence),
                "--output-dir", str(out_dir),
            ])
        self.assertEqual(code, harness.EXIT_FAILED)
        sweep = json.loads((out_dir / "report-sweep.json").read_text(encoding="utf-8"))
        self.assertIn(
            "missing-candidate-metadata",
            {issue["kind"] for issue in sweep["issues"]},
        )

    def test_sweep_no_evidence_is_not_all_clear(self):
        empty = self.root / "empty-evidence"
        empty.mkdir()
        out_dir = self.root / "sweep-out"
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            code = harness.main([
                "sweep", "--root", str(self.root),
                "--evidence-dir", str(empty),
                "--output-dir", str(out_dir),
            ])
        self.assertEqual(code, harness.EXIT_SKIPPED)
        report = json.loads((out_dir / "report-sweep.json").read_text(encoding="utf-8"))
        self.assertEqual(report["status"], "no_evidence")
        self.assertIn("not All clear", report["verdict"])
        self.assertIn("not All clear", stdout.getvalue())

    def test_sweep_requires_existing_evidence_dir(self):
        err = io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
            code = harness.main([
                "sweep", "--root", str(self.root),
                "--evidence-dir", str(self.root / "missing"),
            ])
        self.assertEqual(code, harness.EXIT_ERROR)
        self.assertIn("evidence directory does not exist", err.getvalue())


if __name__ == "__main__":
    unittest.main()
