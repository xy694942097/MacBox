#!/usr/bin/env python3
"""MacBox lightweight SDLC harness.

One local/CI entry with explicit boundaries:

    preflight  detect available targets (Swift / Electron) and toolchains
    verify     fast by default: preflight + type/static + core unit + build + one real smoke
    build      compile the host platform's target (packaging only with --package)
    release    dry-run plan only; never pushes, tags, publishes a Release or writes cloud drives
    sweep      manual read-only review of local out-of-repo Harness reports -> short digest
               (`review` is an alias); never runs checks, changes code, commits, or sends messages

Heavy work is strictly opt-in:
    --with-ui             UI test suite
    --with-real-matrix    full live real-source matrix
    --with-full-xcresult  full Xcode result bundle / attachment export (requires --with-ui)
    --with-cloud-write    cloud-drive write probes (also requires MACBOX_SDLC_CLOUD_WRITE_CONFIRM=1)
    build --package       platform package script (electron-builder on desktop/)

Exit codes: 0 passed, 1 failed / sweep clear issues, 2 usage/refused, 3 skipped (not a pass) /
sweep found no evidence (not All clear).

Borrowed principles come from ZeroOps' SDLC (docs/sdlc/workflow & staged checks);
see docs/development/sdlc-harness.md and docs/development/agent-quality.md.
Kept deliberately small and stdlib-only.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

EXIT_OK = 0
EXIT_FAILED = 1
EXIT_ERROR = 2
EXIT_SKIPPED = 3

CONFIG_PATH = Path(__file__).with_name("config.json")
TARGET_ORDER = ("swift", "electron")
HEAVY_FLAGS = (
    ("with_ui", "--with-ui"),
    ("with_real_matrix", "--with-real-matrix"),
    ("with_full_xcresult", "--with-full-xcresult"),
    ("with_cloud_write", "--with-cloud-write"),
)


class HarnessError(RuntimeError):
    def __init__(self, message: str, exit_code: int = EXIT_ERROR):
        super().__init__(message)
        self.exit_code = exit_code


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def load_config() -> Dict[str, Any]:
    try:
        return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise HarnessError(f"cannot read harness config {CONFIG_PATH}: {exc}")


def host_platform() -> str:
    if sys.platform == "darwin":
        return "macos"
    if sys.platform.startswith("win"):
        return "windows"
    return "linux"


def resolve_platform(requested: Optional[str]) -> str:
    host = host_platform()
    if requested in (None, "", "auto", "host"):
        return host
    if requested != host:
        raise HarnessError(
            f"platform mismatch: requested {requested!r} but host is {host!r}; "
            "the harness only builds the corresponding host platform (no cross-build).",
            EXIT_ERROR,
        )
    return host


def target_supported_on(target: str, platform: str) -> Tuple[bool, str]:
    if target == "swift":
        if platform == "macos":
            return True, ""
        return False, f"Swift/macOS target is not built on {platform}; the macOS CI job covers it"
    if target == "electron":
        if platform in ("macos", "windows", "linux"):
            return True, ""
        return False, f"Electron is not supported on {platform}"
    return False, f"unknown target {target}"


def git_info(root: Path) -> Dict[str, Any]:
    def run_git(*args: str) -> Optional[str]:
        try:
            proc = subprocess.run(
                ["git", *args],
                cwd=str(root),
                capture_output=True,
                text=True,
                timeout=8,
                check=False,
            )
        except (OSError, subprocess.SubprocessError):
            return None
        if proc.returncode != 0:
            return None
        return proc.stdout.strip()

    head = run_git("rev-parse", "--short=12", "HEAD")
    branch = run_git("rev-parse", "--abbrev-ref", "HEAD")
    status = run_git("status", "--porcelain")
    return {
        "head": head or None,
        "branch": branch or None,
        "dirty": bool(status) if status is not None else None,
    }


def detect_package_manager(project_dir: Path, cfg: Dict[str, Any]) -> str:
    if (project_dir / "pnpm-lock.yaml").is_file():
        return "pnpm"
    if (project_dir / "yarn.lock").is_file():
        return "yarn"
    return str(cfg["electron"].get("default_package_manager", "npm"))


def detect_targets(root: Path, cfg: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    electron_cfg = cfg["electron"]
    marker_rel = electron_cfg["marker"]
    project_rel = electron_cfg["project_dir"]
    marker = root / marker_rel
    project_dir = root / project_rel
    electron: Dict[str, Any] = {
        "present": marker.is_file(),
        "marker": marker_rel,
        "projectDir": project_rel,
        "packageManager": detect_package_manager(project_dir, cfg) if marker.is_file() else None,
        "scripts": {},
        "devDependencies": {},
        "configError": None,
    }
    if marker.is_file():
        try:
            pkg = json.loads(marker.read_text(encoding="utf-8"))
            if not isinstance(pkg, dict):
                raise ValueError("package.json root must be an object")
            scripts = pkg.get("scripts") or {}
            deps = pkg.get("devDependencies") or {}
            electron["scripts"] = scripts if isinstance(scripts, dict) else {}
            electron["devDependencies"] = deps if isinstance(deps, dict) else {}
        except (OSError, ValueError) as exc:
            electron["configError"] = str(exc)

    swift_cfg = cfg["swift"]
    project = root / swift_cfg["project"] / "project.pbxproj"
    core = root / swift_cfg["core_package"] / "Package.swift"
    root_package = root / "Package.swift"
    swift: Dict[str, Any] = {
        "present": project.is_file() or core.is_file() or root_package.is_file(),
        "project": swift_cfg["project"],
        "projectPresent": project.is_file(),
        "corePackage": swift_cfg["core_package"],
        "corePackagePresent": core.is_file(),
        "rootPackagePresent": root_package.is_file(),
    }
    return {"swift": swift, "electron": electron}


def select_targets(target_arg: str, detected: Dict[str, Dict[str, Any]]) -> List[str]:
    if target_arg == "auto":
        return [t for t in TARGET_ORDER if detected[t]["present"]]
    if target_arg == "both":
        return list(TARGET_ORDER)
    return [target_arg]


def tool_version(name: str) -> Optional[str]:
    path = shutil.which(name)
    if not path:
        return None
    version_args = ["-version"] if name == "xcodebuild" else ["--version"]
    try:
        proc = subprocess.run(
            [path, *version_args],
            capture_output=True,
            text=True,
            timeout=8,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return path
    first = (proc.stdout or proc.stderr or "").strip().splitlines()
    return first[0].strip() if first else path


def required_tools(target: str, detected: Dict[str, Dict[str, Any]]) -> List[str]:
    if target == "swift":
        info = detected["swift"]
        tools: List[str] = []
        if info["corePackagePresent"]:
            tools.append("swift")
        if info["projectPresent"]:
            tools.append("xcodebuild")
        return tools
    info = detected["electron"]
    pm = info.get("packageManager") or "npm"
    return ["node", pm]


def tool_availability(targets: Iterable[str], detected: Dict[str, Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    names = {"python3"}
    for target in list(targets) + list(TARGET_ORDER):
        names.update(required_tools(target, detected))
    result: Dict[str, Dict[str, Any]] = {}
    for name in sorted(names):
        path = shutil.which(name)
        version = tool_version(name) if path else None
        result[name] = {"available": bool(path), "path": path, "version": version}
    return result


def compute_preflight(root: Path, cfg: Dict[str, Any], target_arg: str) -> Dict[str, Any]:
    detected = detect_targets(root, cfg)
    selected = select_targets(target_arg, detected)
    platform = host_platform()
    tools = tool_availability(selected, detected)
    target_report: Dict[str, Dict[str, Any]] = {}
    ready = True
    overall_notes: List[str] = []

    for target in TARGET_ORDER:
        info = dict(detected[target])
        if not info["present"]:
            if target == "electron":
                note = (
                    f"{info['marker']} not found — Electron branch is not merged into this "
                    "checkout; Electron checks/build are skipped (not a pass)."
                )
            else:
                note = (
                    f"no Swift project markers ({cfg['swift']['project']} / "
                    f"{cfg['swift']['core_package']}) found; Swift checks are skipped (not a pass)."
                )
            info.update({"status": "absent", "selected": target in selected, "note": note})
            target_report[target] = info
            continue
        if info.get("configError"):
            info.update({
                "status": "invalid",
                "selected": target in selected,
                "note": f"{info['marker']} is invalid: {info['configError']}",
            })
            if target in selected:
                ready = False
            target_report[target] = info
            continue
        supported, support_note = target_supported_on(target, platform)
        missing = [t for t in required_tools(target, detected) if not shutil.which(t)]
        if not supported:
            info.update({"status": "skipped", "selected": target in selected, "note": support_note})
            if target in selected:
                ready = False
        elif missing:
            info.update({
                "status": "not-ready",
                "selected": target in selected,
                "missingTools": missing,
                "note": "missing required tool(s): " + ", ".join(missing),
            })
            if target in selected:
                ready = False
        else:
            info.update({"status": "ready", "selected": target in selected, "note": ""})
        target_report[target] = info

    if target_arg == "auto" and not selected:
        overall_notes.append("no Swift or Electron target markers were found")
        ready = False
    if target_arg in ("swift", "electron"):
        info = target_report[target_arg]
        if not info["present"]:
            ready = False
    if any(t not in detected for t in selected):
        ready = False

    return {
        "schemaVersion": 1,
        "stage": "preflight",
        "generatedAt": now_iso(),
        "root": str(root),
        "platform": platform,
        "git": git_info(root),
        "requestedTarget": target_arg,
        "selectedTargets": selected,
        "targets": target_report,
        "tools": tools,
        "ready": ready,
        "notes": overall_notes,
        "heavyOptIns": {
            flag: False for _, flag in HEAVY_FLAGS
        },
        "release": {
            "mode": cfg.get("release", {}).get("mode", "dry-run"),
            "automaticSideEffects": [
                "git push",
                "git tag",
                "GitHub Release publish",
                "cloud-drive writes",
            ],
        },
    }


def render_preflight(report: Dict[str, Any]) -> str:
    lines: List[str] = []
    git = report["git"]
    lines.append("MacBox SDLC Harness — preflight")
    lines.append(f"root: {report.get('root') or 'unknown'}")
    lines.append(
        f"repository: branch={git.get('branch') or 'unknown'} "
        f"head={git.get('head') or 'unknown'} "
        f"dirty={'yes' if git.get('dirty') else ('no' if git.get('dirty') is False else 'unknown')}"
    )
    lines.append(f"platform: host={report['platform']} requested-targets={report['requestedTarget']}")
    lines.append("targets:")
    for target in TARGET_ORDER:
        info = report["targets"][target]
        if info["present"]:
            if target == "electron":
                detail = f"{info['marker']} (packageManager={info['packageManager']})"
            else:
                parts = []
                if info.get("projectPresent"):
                    parts.append(info["project"])
                if info.get("corePackagePresent"):
                    parts.append(info["corePackage"])
                if info.get("rootPackagePresent"):
                    parts.append("Package.swift")
                detail = ", ".join(parts)
            state = info["status"]
            if info.get("selected"):
                tag = f"[selected; {state}]"
            else:
                tag = f"[detected; {state}; not selected]"
            lines.append(f"  {target}: present {tag} — {detail}")
        else:
            lines.append(f"  {target}: absent — {info['note']}")
        if info.get("status") == "ready" and not info["selected"]:
            lines.append(f"    note: {target} present but not selected by --target {report['requestedTarget']}")
    lines.append("tools:")
    for name in sorted(report["tools"]):
        info = report["tools"][name]
        if info["available"]:
            lines.append(f"  {name}: ok ({info['version'] or info['path']})")
        else:
            lines.append(f"  {name}: missing")
    lines.append(
        "heavy opt-ins (all OFF by default; fast never runs them): "
        + ", ".join(flag for _, flag in HEAVY_FLAGS)
        + ", build --package"
    )
    lines.append(
        "release: dry-run only; never pushes, creates tags, publishes GitHub Releases "
        "or writes cloud drives"
    )
    lines.append(f"ready: {'yes' if report['ready'] else 'no'}")
    for note in report["notes"]:
        lines.append(f"note: {note}")
    return "\n".join(lines)


def write_github_output(path: str, target_report: Dict[str, Dict[str, Any]]) -> None:
    lines = [
        f"swift={'true' if target_report['swift']['present'] else 'false'}",
        f"electron={'true' if target_report['electron']['present'] else 'false'}",
    ]
    with open(path, "a", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")


# ---------------------------------------------------------------------------
# Environment hygiene
# ---------------------------------------------------------------------------

LIVE_PREFIXES = ("MACBOX_RUN_LIVE_",)
LIVE_EXACT = (
    "MACBOX_QUARK_TRAILER_ALLOW_NEW_SAVE",
    "MACBOX_RUN_KEYCHAIN_TESTS",
)


def sanitize_env(env: Optional[Dict[str, str]] = None) -> Dict[str, str]:
    """Strip opt-in live/cloud-write env flags so fast never touches cloud drives.

    Only --with-cloud-write (plus MACBOX_SDLC_CLOUD_WRITE_CONFIRM=1) re-adds the
    specific cloud-write flags it needs.
    """
    source = dict(os.environ if env is None else env)
    for key in list(source):
        if key in LIVE_EXACT or any(key.startswith(prefix) for prefix in LIVE_PREFIXES):
            source.pop(key, None)
    return source


def pm_exec_command(pm: str, *args: str) -> List[str]:
    if pm == "npm":
        return [pm, "exec", "--", *args]
    if pm == "pnpm":
        return [pm, "exec", *args]
    if pm == "yarn":
        return [pm, *args]
    return [pm, "exec", "--", *args]


# ---------------------------------------------------------------------------
# Step planning
# ---------------------------------------------------------------------------


def step_spec(
    target: str,
    name: str,
    kind: str,
    mode: str = "command",
    command: Optional[List[str]] = None,
    cwd: Optional[Path] = None,
    env: Optional[Dict[str, str]] = None,
    note: str = "",
    skip: bool = False,
    required: bool = True,
    extra: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    spec: Dict[str, Any] = {
        "target": target,
        "name": name,
        "kind": kind,
        "mode": mode,
        "command": command,
        "cwd": str(cwd) if cwd else None,
        "env": env or {},
        "note": note,
        "skip": skip,
        "required": required,
    }
    if extra:
        spec.update(extra)
    return spec


def find_script(scripts: Dict[str, Any], candidates: Sequence[str]) -> Optional[str]:
    for name in candidates:
        if name in scripts:
            return name
    return None


def build_electron_steps(
    root: Path,
    cfg: Dict[str, Any],
    electron: Dict[str, Any],
    platform: str,
    phase: str,
    opts: Dict[str, Any],
) -> List[Dict[str, Any]]:
    target = "electron"
    ecfg = cfg["electron"]
    project_dir = root / electron["projectDir"]
    pm = electron.get("packageManager") or "npm"
    scripts = electron.get("scripts") or {}
    dev_deps = electron.get("devDependencies") or {}
    steps: List[Dict[str, Any]] = []

    if electron.get("configError"):
        steps.append(step_spec(
            target, "target", "target",
            skip=True, required=True,
            note=f"{electron['marker']} is invalid: {electron['configError']}",
        ))
        return steps

    if phase == "verify":
        # type/static
        typecheck_script = find_script(scripts, ecfg["scripts"]["typecheck"])
        if typecheck_script:
            steps.append(step_spec(
                target, "static", "core", command=[pm, "run", typecheck_script], cwd=project_dir,
            ))
        elif (project_dir / "tsconfig.json").is_file():
            steps.append(step_spec(
                target, "static", "core",
                command=pm_exec_command(pm, "tsc", "--noEmit"),
                cwd=project_dir,
                note="no typecheck script; falling back to tsc --noEmit",
            ))
        else:
            steps.append(step_spec(
                target, "static", "core", skip=True, required=True,
                note="no typecheck script and no tsconfig.json; type/static check unavailable",
            ))
        lint_script = find_script(scripts, ecfg["scripts"]["lint"])
        if lint_script:
            steps.append(step_spec(
                target, "lint", "core", command=[pm, "run", lint_script], cwd=project_dir,
            ))

        # core unit tests
        test_script = find_script(scripts, ecfg["scripts"]["test"])
        if test_script:
            steps.append(step_spec(
                target, "unit", "core", command=[pm, "run", test_script], cwd=project_dir,
            ))
        elif "vitest" in dev_deps:
            steps.append(step_spec(
                target, "unit", "core",
                command=pm_exec_command(pm, "vitest", "run"),
                cwd=project_dir,
                note="no test script; falling back to vitest run",
            ))
        else:
            steps.append(step_spec(
                target, "unit", "core", skip=True, required=True,
                note="no test script and vitest not declared; core unit tests unavailable",
            ))

    # necessary build (shared by verify fast and build stage)
    build_script = find_script(scripts, ecfg["scripts"]["build"])
    if build_script:
        steps.append(step_spec(
            target, "build", "core", command=[pm, "run", build_script], cwd=project_dir,
        ))
    elif "electron-vite" in dev_deps:
        steps.append(step_spec(
            target, "build", "core",
            command=pm_exec_command(pm, "electron-vite", "build"),
            cwd=project_dir,
            note="no build script; falling back to electron-vite build",
        ))
    else:
        steps.append(step_spec(
            target, "build", "core", skip=True, required=True,
            note="no build script and electron-vite not declared; necessary build unavailable",
        ))

    if phase == "build":
        if opts.get("package"):
            pkg_script_name = (ecfg.get("package_scripts") or {}).get(platform)
            if not pkg_script_name:
                steps.append(step_spec(
                    target, "package", "heavy", skip=True, required=True,
                    note=f"no package script configured for platform {platform}",
                ))
            elif pkg_script_name in scripts:
                steps.append(step_spec(
                    target, "package", "heavy",
                    command=[pm, "run", pkg_script_name],
                    cwd=project_dir,
                    note=f"explicit opt-in packaging for {platform}",
                ))
            else:
                steps.append(step_spec(
                    target, "package", "heavy", skip=True, required=True,
                    note=f"package script {pkg_script_name!r} not defined in {electron['marker']}",
                ))
        return steps

    # one real smoke (fast default)
    smoke_script = find_script(scripts, ecfg["scripts"]["smoke"])
    if smoke_script:
        steps.append(step_spec(
            target, "smoke", "core",
            command=[pm, "run", smoke_script],
            cwd=project_dir,
            note=f"package script {smoke_script}",
        ))
    else:
        steps.append(step_spec(
            target, "smoke", "core",
            mode="smoke_electron",
            command=["<electron>", "."],
            cwd=project_dir,
            note="launch built Electron app; verify state bootstrap in isolated MACBOX_STATE_DIR",
            extra={"projectDir": str(project_dir)},
        ))

    # heavy opt-ins
    if opts.get("with_ui"):
        ui_script = find_script(scripts, ecfg["scripts"]["ui"])
        if ui_script:
            steps.append(step_spec(
                target, "ui", "heavy",
                command=[pm, "run", ui_script],
                cwd=project_dir,
                note=f"explicit --with-ui (package script {ui_script})",
                required=False,
            ))
        else:
            steps.append(step_spec(
                target, "ui", "heavy", skip=True, required=False,
                note="explicit --with-ui requested but no UI script is defined in desktop/package.json; skipped",
            ))
        if opts.get("with_full_xcresult"):
            steps.append(step_spec(
                target, "full-xcresult", "heavy", skip=True, required=False,
                note="--with-full-xcresult is Swift/Xcode-only; Electron UI uses its own script",
            ))

    if opts.get("with_real_matrix"):
        matrix_script = find_script(scripts, ecfg["scripts"]["real_matrix"])
        if matrix_script:
            steps.append(step_spec(
                target, "real-matrix", "heavy",
                command=[pm, "run", matrix_script],
                cwd=project_dir,
                note=f"explicit --with-real-matrix (package script {matrix_script})",
                required=False,
            ))
        else:
            steps.append(step_spec(
                target, "real-matrix", "heavy", skip=True, required=False,
                note="explicit --with-real-matrix requested but no real-matrix/real-playback script is defined; skipped",
            ))

    if opts.get("with_cloud_write"):
        cloud_script = find_script(scripts, ecfg["scripts"]["cloud_write"])
        if cloud_script:
            steps.append(step_spec(
                target, "cloud-write", "heavy",
                command=[pm, "run", cloud_script],
                cwd=project_dir,
                note="explicit --with-cloud-write (package script "
                     f"{cloud_script}); confirm env MACBOX_SDLC_CLOUD_WRITE_CONFIRM=1 was checked",
                required=False,
            ))
        else:
            steps.append(step_spec(
                target, "cloud-write", "heavy", skip=True, required=False,
                note="explicit --with-cloud-write requested but no cloud-write script is defined; skipped",
            ))
    return steps


def swift_app_path(root: Path, cfg: Dict[str, Any]) -> Path:
    scfg = cfg["swift"]
    return (
        root / scfg["derived_data"] / "Build" / "Products" / scfg["configuration"] / "MacBox.app"
    )


def swift_xcodebuild_cmd(cfg: Dict[str, Any], root: Path, action: str = "build") -> List[str]:
    scfg = cfg["swift"]
    return [
        "xcodebuild",
        "-project", scfg["project"],
        "-scheme", scfg["scheme"],
        "-configuration", scfg["configuration"],
        "-destination", "platform=macOS",
        "-derivedDataPath", str(root / scfg["derived_data"]),
        action,
    ]


def build_swift_steps(
    root: Path,
    cfg: Dict[str, Any],
    swift: Dict[str, Any],
    platform: str,
    phase: str,
    opts: Dict[str, Any],
) -> List[Dict[str, Any]]:
    target = "swift"
    scfg = cfg["swift"]
    core_rel = swift["corePackage"]
    root_package_rel = "."
    steps: List[Dict[str, Any]] = []

    if phase == "verify":
        if swift.get("corePackagePresent"):
            steps.append(step_spec(
                target, "static", "core",
                command=["swift", "build", "--package-path", core_rel],
                cwd=root,
                note="Swift core compile/type check (no separate Swift linter configured)",
            ))
            steps.append(step_spec(
                target, "unit", "core",
                command=["swift", "test", "--package-path", core_rel],
                cwd=root,
                note="MacBoxCore unit tests; live/cloud-write tests stay skipped because live env flags are stripped",
            ))
        else:
            steps.append(step_spec(
                target, "static", "core", skip=True, required=False,
                note=f"{core_rel}/Package.swift not found; Swift compile/type check is covered by the app build",
            ))
            steps.append(step_spec(
                target, "unit", "core", skip=True, required=True,
                note=f"{core_rel}/Package.swift not found; core unit tests unavailable",
            ))

    if swift.get("projectPresent"):
        steps.append(step_spec(
            target, "build", "core",
            command=swift_xcodebuild_cmd(cfg, root, "build"),
            cwd=root,
            note="macOS Debug app build (fast necessary build)",
        ))
    elif swift.get("rootPackagePresent"):
        steps.append(step_spec(
            target, "build", "core",
            command=["swift", "build", "--package-path", root_package_rel],
            cwd=root,
        ))
    else:
        steps.append(step_spec(
            target, "build", "core", skip=True, required=True,
            note="no Xcode project or root Package.swift found; necessary build unavailable",
        ))

    if phase == "build":
        if opts.get("package"):
            steps.append(step_spec(
                target, "package", "heavy", skip=True, required=False,
                note="packaging is not implemented for the Swift reference target; this harness only compiles Debug app",
            ))
        return steps

    app_path = swift_app_path(root, cfg)
    steps.append(step_spec(
        target, "smoke", "core",
        mode="smoke_swift",
        command=["swift_smoke.swift", str(root / scfg["default_sources"])],
        cwd=root,
        note=(
            "real core smoke: compile with MacBoxCore, parse MacBox/DefaultSources.json and "
            "build CMS URLs (no GUI, Keychain, or network); confirms MacBox.app build artifact exists"
        ),
        extra={
            "appPath": str(app_path),
            "defaultSources": str(root / scfg["default_sources"]),
            "coreSources": str(root / scfg["core_package"] / "Sources" / "MacBoxCore"),
            "smokeScript": str(Path(__file__).with_name("swift_smoke.swift")),
        },
    ))

    # heavy opt-ins
    if opts.get("with_ui"):
        ui_script = root / scfg["ui_script"]
        if opts.get("with_full_xcresult"):
            if ui_script.is_file():
                steps.append(step_spec(
                    target, "ui", "heavy",
                    command=["bash", str(ui_script)],
                    cwd=root,
                    note="explicit --with-ui --with-full-xcresult: full XCUITest suite + TestEvidence xcresult export",
                    required=False,
                ))
            else:
                steps.append(step_spec(
                    target, "ui", "heavy", skip=True, required=False,
                    note=f"explicit --with-full-xcresult requested but {scfg['ui_script']} was not found; skipped",
                ))
        else:
            steps.append(step_spec(
                target, "ui", "heavy",
                command=swift_xcodebuild_cmd(cfg, root, "test"),
                cwd=root,
                note="explicit --with-ui: XCUITest suite without full xcresult attachment export",
                required=False,
            ))

    if opts.get("with_real_matrix"):
        matrix_script = root / scfg["real_matrix_script"]
        if matrix_script.is_file():
            steps.append(step_spec(
                target, "real-matrix", "heavy",
                command=[sys.executable, str(matrix_script)],
                cwd=root,
                note="explicit --with-real-matrix: live 8-URL probe writes TestEvidence/real-sources-matrix.*",
                required=False,
            ))
        else:
            steps.append(step_spec(
                target, "real-matrix", "heavy", skip=True, required=False,
                note=f"explicit --with-real-matrix requested but {scfg['real_matrix_script']} was not found; skipped",
            ))

    if opts.get("with_cloud_write"):
        cloud_cfg = scfg["cloud_write"]
        if swift.get("corePackagePresent"):
            steps.append(step_spec(
                target, "cloud-write", "heavy",
                command=[
                    "swift", "test", "--package-path", core_rel,
                    "--filter", cloud_cfg["filter"],
                ],
                cwd=root,
                env=dict(cloud_cfg.get("env") or {}),
                note="explicit --with-cloud-write (double-confirmed): cloud-drive save probe for "
                     f"{cloud_cfg['filter']}",
                required=False,
            ))
        else:
            steps.append(step_spec(
                target, "cloud-write", "heavy", skip=True, required=False,
                note="explicit --with-cloud-write requested but MacBoxCore package is absent; skipped",
            ))
    return steps


def plan_for_target(
    root: Path,
    cfg: Dict[str, Any],
    detected: Dict[str, Dict[str, Any]],
    target: str,
    platform: str,
    phase: str,
    opts: Dict[str, Any],
) -> List[Dict[str, Any]]:
    info = detected[target]
    if not info["present"]:
        if target == "electron":
            note = (
                f"{info['marker']} not found — Electron branch is not merged into this checkout; "
                "Electron checks/build skipped (not a pass)."
            )
        else:
            note = "no Swift project markers found; Swift checks/build skipped (not a pass)."
        return [step_spec(target, "target", "target", skip=True, required=False, note=note)]
    supported, support_note = target_supported_on(target, platform)
    if not supported:
        return [step_spec(target, "target", "target", skip=True, required=False, note=support_note)]
    if target == "electron":
        return build_electron_steps(root, cfg, info, platform, phase, opts)
    return build_swift_steps(root, cfg, info, "macos", phase, opts)


# ---------------------------------------------------------------------------
# Execution
# ---------------------------------------------------------------------------


def tail_text(path: Path, lines: int = 20) -> str:
    try:
        content = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return ""
    return "\n".join(content[-lines:])


def stop_process(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    try:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                capture_output=True, text=True, timeout=10, check=False,
            )
        else:
            os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
    except (OSError, subprocess.SubprocessError):
        try:
            proc.terminate()
        except OSError:
            pass
    try:
        proc.wait(timeout=4)
    except subprocess.TimeoutExpired:
        try:
            if os.name == "nt":
                proc.kill()
            else:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except (OSError, subprocess.SubprocessError):
            pass
        try:
            proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            pass


def read_state_config_list(state_file: Path) -> Optional[List[Any]]:
    try:
        data = json.loads(state_file.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    for key in ("configurations", "configs"):
        value = data.get(key)
        if isinstance(value, list):
            return value
    return None


class Recorder:
    def __init__(self, root: Path, cfg: Dict[str, Any], stage: str, output_dir: Path):
        self.root = root
        self.cfg = cfg
        self.stage = stage
        self.output_dir = output_dir
        self.log_dir = output_dir / "logs"
        self.log_dir.mkdir(parents=True, exist_ok=True)
        self.steps: List[Dict[str, Any]] = []
        self.started_at = now_iso()

    def record(self, spec: Dict[str, Any], **fields: Any) -> Dict[str, Any]:
        entry = {
            "target": spec.get("target"),
            "name": spec.get("name"),
            "kind": spec.get("kind"),
            "required": spec.get("required", True),
            "command": spec.get("command"),
            "note": spec.get("note", ""),
        }
        entry.update(fields)
        self.steps.append(entry)
        return entry

    def log_path(self, spec: Dict[str, Any], suffix: str = ".log") -> Tuple[Path, str]:
        rel = f"logs/{spec['target']}-{spec['name']}{suffix}"
        return self.output_dir / rel, rel


def display_cmd(command: Optional[Sequence[str]]) -> str:
    if not command:
        return "<none>"
    if os.name == "nt":
        return subprocess.list2cmdline(list(command))
    import shlex
    return shlex.join(list(command))


def windows_needs_shell(command: Optional[Sequence[str]]) -> bool:
    """Batch commands such as npm.cmd cannot be started directly by CreateProcess."""
    if os.name != "nt" or not command:
        return False
    executable = shutil.which(command[0]) or command[0]
    return Path(executable).suffix.lower() in (".cmd", ".bat")


def execute_command_step(rec: Recorder, spec: Dict[str, Any], base_env: Dict[str, str]) -> None:
    command = spec.get("command")
    if not command:
        rec.record(spec, status="failed", exitCode=127, note="missing command")
        print(f"[fail] {spec['target']}/{spec['name']}: missing command")
        return
    cwd = Path(spec["cwd"]) if spec.get("cwd") else rec.root
    env = dict(base_env)
    env.update(spec.get("env") or {})
    log_path, log_rel = rec.log_path(spec)
    print(f"[step] {spec['target']}/{spec['name']}: {display_cmd(command)}")
    started = time.monotonic()
    with log_path.open("w", encoding="utf-8") as log:
        log.write(f"$ {display_cmd(command)}\n")
        log.write(f"cwd: {cwd}\n\n")
        log.flush()
        try:
            proc = subprocess.Popen(
                list(command),
                cwd=str(cwd),
                env=env,
                shell=windows_needs_shell(command),
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                errors="replace",
                bufsize=1,
            )
        except OSError as exc:
            message = f"failed to start command: {exc}"
            log.write(message + "\n")
            duration = round(time.monotonic() - started, 2)
            rec.record(spec, status="failed", exitCode=127, durationSeconds=duration,
                       log=log_rel, note=message)
            print(f"[fail] {spec['target']}/{spec['name']}: {message}")
            return
        assert proc.stdout is not None
        for line in proc.stdout:
            sys.stdout.write(line)
            sys.stdout.flush()
            log.write(line)
        rc = proc.wait()
    duration = round(time.monotonic() - started, 2)
    status = "passed" if rc == 0 else "failed"
    rec.record(spec, status=status, exitCode=rc, durationSeconds=duration, log=log_rel)
    mark = "pass" if rc == 0 else "fail"
    print(f"[{mark}] {spec['target']}/{spec['name']} (exit={rc}, {duration}s, log={log_rel})")


def run_smoke_swift(rec: Recorder, spec: Dict[str, Any], base_env: Dict[str, str], timeout: float) -> None:
    target, name = spec["target"], spec["name"]
    app_path = Path(spec["appPath"])
    app_binary = app_path / "Contents" / "MacOS" / "MacBox"
    default_sources = Path(spec.get("defaultSources") or "")
    core_sources = Path(spec.get("coreSources") or "")
    smoke_script = Path(spec.get("smokeScript") or "")
    log_path, log_rel = rec.log_path(spec)
    started = time.monotonic()
    print(f"[step] {target}/{name}: compile+run real MacBoxCore smoke against {default_sources.name}")
    failure: Optional[str] = None
    exit_code: Optional[int] = None
    if not app_binary.is_file():
        failure = f"built app binary not found at {app_binary}; run the build stage first"
    elif not default_sources.is_file():
        failure = f"default sources not found at {default_sources}"
    elif not smoke_script.is_file():
        failure = f"harness smoke script not found at {smoke_script}"
    elif not core_sources.is_dir() or not list(core_sources.glob("*.swift")):
        failure = f"MacBoxCore sources not found at {core_sources}"

    temp_dir = rec.output_dir / "smoke-swift-build"
    if failure is None:
        shutil.rmtree(temp_dir, ignore_errors=True)
        temp_dir.mkdir(parents=True, exist_ok=True)
        core_files = sorted(core_sources.glob("*.swift"))
        copied_core = []
        try:
            for source in core_files:
                destination = temp_dir / source.name
                shutil.copy2(source, destination)
                copied_core.append(str(destination))
            local_smoke = temp_dir / "swift_smoke.swift"
            shutil.copy2(smoke_script, local_smoke)
            binary = temp_dir / "macbox-swift-smoke"
            command = ["swiftc", "-parse-as-library", str(local_smoke), *copied_core, "-o", str(binary)]
            with log_path.open("w", encoding="utf-8") as log:
                log.write(f"$ {display_cmd(command)}\n\n")
                log.flush()
                try:
                    compiled = subprocess.run(
                        command,
                        cwd=str(temp_dir),
                        env=base_env,
                        stdout=log,
                        stderr=subprocess.STDOUT,
                        text=True,
                        timeout=max(timeout, 90),
                        check=False,
                    )
                except (OSError, subprocess.SubprocessError) as exc:
                    failure = f"swiftc failed to start: {exc}"
                else:
                    if compiled.returncode != 0:
                        exit_code = compiled.returncode
                        failure = f"swiftc exited with code {compiled.returncode}"
                if failure is None:
                    probe_cmd = [str(binary), str(default_sources)]
                    log.write(f"\n$ {display_cmd(probe_cmd)}\n\n")
                    log.flush()
                    try:
                        probe = subprocess.run(
                            probe_cmd,
                            cwd=str(rec.root),
                            env=base_env,
                            capture_output=True,
                            text=True,
                            timeout=timeout,
                            check=False,
                        )
                    except (OSError, subprocess.SubprocessError) as exc:
                        failure = f"smoke probe failed to start: {exc}"
                    else:
                        log.write(probe.stdout or "")
                        if probe.stderr:
                            log.write("\n[stderr]\n" + probe.stderr)
                        if probe.returncode != 0:
                            exit_code = probe.returncode
                            failure = f"smoke probe exited with code {probe.returncode}"
                        else:
                            try:
                                raw_output = (probe.stdout or "").strip()
                                start = raw_output.find("{")
                                if start < 0:
                                    raise ValueError("no JSON object in stdout")
                                parsed = json.loads(raw_output[start:])
                                if not isinstance(parsed, dict) or not parsed.get("supportedCount"):
                                    raise ValueError("summary has no supportedCount")
                            except (ValueError, IndexError) as exc:
                                exit_code = 1
                                failure = f"smoke probe output was invalid JSON summary: {exc}"
        except OSError as exc:
            failure = f"smoke setup failed: {exc}"
    else:
        log_path.write_text(failure + "\n", encoding="utf-8")

    duration = round(time.monotonic() - started, 2)
    if failure is None:
        note = (
            "real core smoke passed: MacBox.app artifact exists, MacBoxCore parsed "
            f"{Path(spec['defaultSources']).name}, supported sites and CMS URLs built"
        )
        rec.record(spec, status="passed", exitCode=0, durationSeconds=duration,
                   log=log_rel, note=note)
        print(f"[pass] {target}/{name} ({duration}s, log={log_rel}): {note}")
    else:
        log_tail = tail_text(log_path)
        note = failure + (f"; log tail: {log_tail}" if log_tail else "")
        rec.record(spec, status="failed", exitCode=exit_code, durationSeconds=duration,
                   log=log_rel, note=note)
        print(f"[fail] {target}/{name} ({duration}s, log={log_rel}): {note}")


def find_electron_binary(project_dir: Path) -> Optional[Path]:
    dist = project_dir / "node_modules" / "electron" / "dist"
    candidates = [
        dist / "Electron.app" / "Contents" / "MacOS" / "Electron",
        dist / "electron.exe",
        dist / "electron",
        project_dir / "node_modules" / ".bin" / "electron.cmd",
        project_dir / "node_modules" / ".bin" / "electron",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def run_smoke_electron(rec: Recorder, spec: Dict[str, Any], base_env: Dict[str, str], timeout: float) -> None:
    target, name = spec["target"], spec["name"]
    project_dir = Path(spec["projectDir"])
    log_path, log_rel = rec.log_path(spec)
    started = time.monotonic()
    print(f"[step] {target}/{name}: launch built Electron app with isolated MACBOX_STATE_DIR")
    binary = find_electron_binary(project_dir)
    if not binary:
        duration = round(time.monotonic() - started, 2)
        message = (
            f"local Electron binary not found under {project_dir / 'node_modules' / 'electron' / 'dist'}; "
            "run the package manager install step first"
        )
        log_path.write_text(message + "\n", encoding="utf-8")
        rec.record(spec, status="failed", exitCode=None, durationSeconds=duration,
                   log=log_rel, note=message)
        print(f"[fail] {target}/{name}: {message}")
        return

    state_dir = rec.output_dir / "smoke-state-electron"
    profile_dir = rec.output_dir / "smoke-profile-electron"
    shutil.rmtree(state_dir, ignore_errors=True)
    shutil.rmtree(profile_dir, ignore_errors=True)
    state_dir.mkdir(parents=True, exist_ok=True)
    profile_dir.mkdir(parents=True, exist_ok=True)
    env = dict(base_env)
    env["MACBOX_STATE_DIR"] = str(state_dir)
    env["ELECTRON_ENABLE_LOGGING"] = "1"
    env.pop("MACBOX_DISABLE_AUTO_DEFAULTS", None)
    state_file = state_dir / "desktop-state.json"
    command = [str(binary), f"--user-data-dir={profile_dir}", "."]

    with log_path.open("w", encoding="utf-8") as log:
        log.write(f"$ {display_cmd(command)} (smoke, timeout={timeout}s)\n")
        log.write(f"MACBOX_STATE_DIR={state_dir}\n\n")
        log.flush()
        try:
            proc = subprocess.Popen(
                command,
                cwd=str(project_dir),
                env=env,
                shell=windows_needs_shell(command),
                stdout=log,
                stderr=subprocess.STDOUT,
                start_new_session=(os.name != "nt"),
                creationflags=(subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0),
            )
        except OSError as exc:
            duration = round(time.monotonic() - started, 2)
            log.write(f"\nfailed to launch Electron: {exc}\n")
            rec.record(spec, status="failed", exitCode=127, durationSeconds=duration,
                       log=log_rel, note=f"failed to launch Electron: {exc}")
            print(f"[fail] {target}/{name}: failed to launch Electron: {exc}")
            return
        deadline = time.monotonic() + timeout
        status = "failed"
        exit_code: Optional[int] = None
        note = ""
        try:
            while time.monotonic() < deadline:
                if state_file.is_file():
                    configs = read_state_config_list(state_file)
                    if configs:
                        status = "passed"
                        note = (
                            f"launched Electron app; {state_file.name} bootstrapped "
                            f"{len(configs)} configuration(s)"
                        )
                        break
                rc = proc.poll()
                if rc is not None:
                    exit_code = rc
                    note = f"Electron exited early with code {rc} before writing bootstrapped state"
                    break
                time.sleep(0.2)
            if status != "passed" and not note:
                if state_file.is_file():
                    configs = read_state_config_list(state_file)
                    if configs is not None:
                        note = f"{state_file.name} was written but contains no configs ({len(configs)})"
                    else:
                        note = f"{state_file.name} was written but is not valid JSON state"
                else:
                    note = f"timed out after {timeout}s waiting for {state_file.name} bootstrap"
        finally:
            stop_process(proc)
    duration = round(time.monotonic() - started, 2)
    if status != "passed":
        log_tail = tail_text(log_path)
        if log_tail:
            note = note + f"; log tail: {log_tail}"
    rec.record(spec, status=status, exitCode=exit_code if status != "passed" else 0,
               durationSeconds=duration, log=log_rel, note=note)
    mark = "pass" if status == "passed" else "fail"
    print(f"[{mark}] {target}/{name} ({duration}s, log={log_rel}): {note}")


def execute_step(rec: Recorder, spec: Dict[str, Any], base_env: Dict[str, str], opts: Dict[str, Any]) -> None:
    if spec.get("skip"):
        if spec.get("required", True):
            rec.record(spec, status="failed", exitCode=None,
                       note="required check unavailable: " + spec.get("note", ""))
            print(f"[fail] {spec['target']}/{spec['name']}: required check unavailable — {spec.get('note', '')}")
        else:
            rec.record(spec, status="skipped", exitCode=None, note=spec.get("note", ""))
            print(f"[skip] {spec['target']}/{spec['name']}: {spec.get('note', '')}")
        return
    mode = spec.get("mode", "command")
    if mode == "smoke_swift":
        run_smoke_swift(rec, spec, base_env, float(opts.get("smoke_timeout", 60)))
    elif mode == "smoke_electron":
        run_smoke_electron(rec, spec, base_env, float(opts.get("smoke_timeout", 60)))
    else:
        execute_command_step(rec, spec, base_env)


def summarize(rec: Recorder) -> Dict[str, Any]:
    counts = {"passed": 0, "failed": 0, "skipped": 0}
    for step in rec.steps:
        counts[step["status"]] = counts.get(step["status"], 0) + 1
    target_status: Dict[str, str] = {}
    for target in TARGET_ORDER:
        steps = [s for s in rec.steps if s["target"] == target]
        if not steps:
            continue
        if any(s["status"] == "failed" for s in steps):
            target_status[target] = "failed"
        elif any(s["status"] == "passed" for s in steps):
            target_status[target] = "passed"
        else:
            target_status[target] = "skipped"
    if counts["failed"]:
        status, code = "failed", EXIT_FAILED
    elif not any(v == "passed" for v in target_status.values()):
        status, code = "skipped", EXIT_SKIPPED
    elif counts["skipped"]:
        status, code = "passed_with_skips", EXIT_OK
    else:
        status, code = "passed", EXIT_OK
    return {
        "status": status,
        "exitCode": code,
        "counts": counts,
        "targetStatus": target_status,
        "skippedSteps": [
            f"{s['target']}/{s['name']}: {s.get('note', '')}"
            for s in rec.steps if s["status"] == "skipped"
        ],
    }


def write_report(rec: Recorder, report: Dict[str, Any]) -> Path:
    path = rec.output_dir / f"report-{rec.stage}.json"
    path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path


def resolve_output_dir(arg: Optional[str]) -> Path:
    if arg:
        path = Path(arg).expanduser().resolve()
    elif os.environ.get("MACBOX_SDLC_OUTPUT_DIR"):
        path = Path(os.environ["MACBOX_SDLC_OUTPUT_DIR"]).expanduser().resolve()
    else:
        path = Path(tempfile.mkdtemp(prefix="macbox-sdlc-"))
    path.mkdir(parents=True, exist_ok=True)
    return path


def validate_heavy_opts(args: argparse.Namespace, cfg: Dict[str, Any]) -> Dict[str, Any]:
    if args.with_full_xcresult and not args.with_ui:
        raise HarnessError("--with-full-xcresult requires --with-ui (it only adds full evidence export to UI tests)")
    if args.with_cloud_write:
        confirm_env = cfg.get("cloud_write_confirm_env", "MACBOX_SDLC_CLOUD_WRITE_CONFIRM")
        if os.environ.get(confirm_env) != "1":
            raise HarnessError(
                "--with-cloud-write refused: it can write to a user cloud drive. "
                f"Set {confirm_env}=1 only when you explicitly authorize that probe.",
                EXIT_ERROR,
            )
    return {
        "with_ui": bool(args.with_ui),
        "with_real_matrix": bool(args.with_real_matrix),
        "with_full_xcresult": bool(args.with_full_xcresult),
        "with_cloud_write": bool(args.with_cloud_write),
        "package": bool(getattr(args, "package", False)),
    }


def print_summary(rec: Recorder, result: Dict[str, Any], stage: str, profile: str,
                  heavy_opts: Dict[str, Any]) -> None:
    print("")
    print(f"SDLC harness {stage} ({profile}) — result: {result['status'].upper()} (exit {result['exitCode']})")
    for target, status in result["targetStatus"].items():
        print(f"  target {target}: {status}")
    failed = [s for s in rec.steps if s["status"] == "failed"]
    skipped = [s for s in rec.steps if s["status"] == "skipped"]
    print(
        f"  steps: {result['counts']['passed']} passed, {result['counts']['failed']} failed, "
        f"{result['counts']['skipped']} skipped"
    )
    for step in failed:
        print(f"  [failed] {step['target']}/{step['name']}: {step.get('note') or 'exit=' + str(step.get('exitCode'))}")
    for step in skipped:
        print(f"  [skipped] {step['target']}/{step['name']}: {step.get('note', '')}")
    enabled = [flag for key, flag in HEAVY_FLAGS if heavy_opts.get(key)]
    if heavy_opts.get("package"):
        enabled.append("build --package")
    print("  heavy opt-ins: " + (", ".join(enabled) if enabled else "none (fast defaults only)"))


# ---------------------------------------------------------------------------
# Stages
# ---------------------------------------------------------------------------


def run_verify(root: Path, cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    platform = resolve_platform(args.platform)
    heavy = validate_heavy_opts(args, cfg)
    detected = detect_targets(root, cfg)
    selected = select_targets(args.target, detected)
    if args.target == "auto" and not selected:
        print("[error] no Swift or Electron target markers were found.", file=sys.stderr)
        return EXIT_FAILED
    output_dir = resolve_output_dir(args.output_dir)
    rec = Recorder(root, cfg, "verify", output_dir)
    base_env = sanitize_env()
    opts = dict(heavy)
    opts.update({"smoke_timeout": args.smoke_timeout})

    print(f"SDLC harness verify (fast) — root={root} platform={platform}")
    preflight = compute_preflight(root, cfg, args.target)
    print(render_preflight(preflight))
    print("")

    for target in selected:
        info = detected[target]
        if info["present"]:
            missing = [tool for tool in required_tools(target, detected) if not shutil.which(tool)]
            if missing:
                spec = step_spec(target, "toolchain", "target", skip=True, required=True,
                                 note="missing required tool(s): " + ", ".join(missing))
                execute_step(rec, spec, base_env, opts)
                continue
            if info.get("configError"):
                spec = step_spec(target, "target", "target", skip=True, required=True,
                                 note=f"{info['marker']} is invalid: {info['configError']}")
                execute_step(rec, spec, base_env, opts)
                continue
        specs = plan_for_target(root, cfg, detected, target, platform, "verify", opts)
        build_failed = False
        for spec in specs:
            if spec["name"] == "smoke" and build_failed:
                execute_step(rec, {**spec, "skip": True, "required": False,
                                   "note": "previous necessary build failed; smoke not run"}, base_env, opts)
                continue
            execute_step(rec, spec, base_env, opts)
            if rec.steps and rec.steps[-1]["status"] == "failed" and rec.steps[-1]["name"] == "build":
                build_failed = True

    result = summarize(rec)
    finished = now_iso()
    report = {
        "schemaVersion": 1,
        "stage": "verify",
        "profile": "fast",
        "root": str(root),
        "platform": platform,
        "git": git_info(root),
        "startedAt": rec.started_at,
        "finishedAt": finished,
        "requestedTarget": args.target,
        "selectedTargets": selected,
        "heavyOptIns": heavy,
        "preflight": preflight,
        "steps": rec.steps,
        **result,
        "reportFile": f"report-verify.json",
    }
    report_path = write_report(rec, report)
    print_summary(rec, result, "verify", "fast", heavy)
    print(f"  report: {report_path}")
    print(f"  logs:   {rec.log_dir}")
    if args.json:
        print(json.dumps(report, ensure_ascii=False))
    if result["status"] == "skipped":
        print("[skip] nothing was verified; skipped is NOT a pass.")
    return result["exitCode"]


def run_build(root: Path, cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    platform = resolve_platform(args.platform)
    heavy = {"with_ui": False, "with_real_matrix": False, "with_full_xcresult": False,
             "with_cloud_write": False, "package": bool(args.package)}
    detected = detect_targets(root, cfg)
    selected = select_targets(args.target, detected)
    if args.target == "auto" and not selected:
        print("[error] no Swift or Electron target markers were found.", file=sys.stderr)
        return EXIT_FAILED
    output_dir = resolve_output_dir(args.output_dir)
    rec = Recorder(root, cfg, "build", output_dir)
    base_env = sanitize_env()
    opts = dict(heavy)
    print(f"SDLC harness build — root={root} platform={platform} package={opts['package']}")
    preflight = compute_preflight(root, cfg, args.target)
    print(render_preflight(preflight))
    print("")

    for target in selected:
        info = detected[target]
        if info["present"]:
            missing = [tool for tool in required_tools(target, detected) if not shutil.which(tool)]
            if missing:
                spec = step_spec(target, "toolchain", "target", skip=True, required=True,
                                 note="missing required tool(s): " + ", ".join(missing))
                execute_step(rec, spec, base_env, opts)
                continue
        specs = plan_for_target(root, cfg, detected, target, platform, "build", opts)
        for spec in specs:
            execute_step(rec, spec, base_env, opts)

    result = summarize(rec)
    report = {
        "schemaVersion": 1,
        "stage": "build",
        "root": str(root),
        "platform": platform,
        "git": git_info(root),
        "startedAt": rec.started_at,
        "finishedAt": now_iso(),
        "requestedTarget": args.target,
        "selectedTargets": selected,
        "package": opts["package"],
        "steps": rec.steps,
        **result,
        "reportFile": "report-build.json",
    }
    report_path = write_report(rec, report)
    print_summary(rec, result, "build", "fast", heavy)
    print(f"  report: {report_path}")
    print(f"  logs:   {rec.log_dir}")
    if args.json:
        print(json.dumps(report, ensure_ascii=False))
    if result["status"] == "skipped":
        print("[skip] nothing was built; skipped is NOT a pass.")
    return result["exitCode"]


def release_plan(root: Path, cfg: Dict[str, Any], args: argparse.Namespace) -> Dict[str, Any]:
    platform = host_platform()
    if args.platform not in (None, "", "auto", "host") and args.platform != platform:
        raise HarnessError(
            f"platform mismatch: requested {args.platform!r} but host is {platform!r}; "
            "release dry-run only plans for the current host.",
            EXIT_ERROR,
        )
    detected = detect_targets(root, cfg)
    selected = select_targets(args.target, detected)
    targets = {
        target: {
            "present": detected[target]["present"],
            "selected": target in selected,
            "note": (
                "" if detected[target]["present"]
                else ("desktop/package.json not found — Electron not merged" if target == "electron"
                      else "no Swift project markers found")
            ),
        }
        for target in TARGET_ORDER
    }
    would_do = [
        f"python3 scripts/sdlc/harness.py verify --target {args.target} --platform {platform}",
        "run on a clean, reviewed commit and record the commit SHA in the manual release record",
    ]
    if selected and "swift" in selected:
        would_do.append(
            f"python3 scripts/sdlc/harness.py build --target swift --platform {platform} "
            "(compile only; packaging is manual and outside this harness)"
        )
    if selected and "electron" in selected:
        would_do.append(
            f"python3 scripts/sdlc/harness.py build --target electron --platform {platform} --package "
            "(explicit manual packaging opt-in; no publish)"
        )
    would_do.append(
        "manual approval outside the harness for any git push / tag / GitHub Release / cloud-drive operation"
    )
    return {
        "schemaVersion": 1,
        "stage": "release",
        "mode": "dry-run",
        "executeDisabled": bool(cfg.get("release", {}).get("execute_disabled", True)),
        "root": str(root),
        "platform": platform,
        "git": git_info(root),
        "generatedAt": now_iso(),
        "requestedTarget": args.target,
        "targets": targets,
        "selectedTargets": selected,
        "wouldDo": would_do,
        "executedActions": [],
        "refusedActions": [
            "git push",
            "git tag",
            "GitHub Release publish",
            "cloud-drive writes",
            "automatic executable release",
        ],
        "note": (
            "Dry-run only. This harness never pushes, tags, publishes a GitHub Release, "
            "or writes to any cloud drive. --execute is intentionally refused."
        ),
    }


def run_release(root: Path, cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    if args.execute:
        print(
            "[refused] release --execute is disabled by design: the harness must never push, "
            "create tags, publish a GitHub Release, or modify a cloud drive.",
            file=sys.stderr,
        )
        return EXIT_ERROR
    plan = release_plan(root, cfg, args)
    output_dir = resolve_output_dir(args.output_dir)
    report_path = output_dir / "report-release.json"
    report_path.write_text(json.dumps(plan, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("MacBox SDLC Harness — release (dry-run)")
    git = plan["git"]
    print(f"repository: branch={git.get('branch') or 'unknown'} head={git.get('head') or 'unknown'} "
          f"dirty={'yes' if git.get('dirty') else ('no' if git.get('dirty') is False else 'unknown')}")
    print(f"platform: {plan['platform']} requested-targets={plan['requestedTarget']}")
    for target in TARGET_ORDER:
        info = plan["targets"][target]
        state = "present" if info["present"] else "absent (skipped, not a pass)"
        selected = "selected" if info["selected"] else "not-selected"
        print(f"  {target}: {state}, {selected}" + (f" — {info['note']}" if info["note"] else ""))
    print("would do (planning only, nothing executed):")
    for item in plan["wouldDo"]:
        print(f"  - {item}")
    print("never done automatically by this harness: " + ", ".join(plan["refusedActions"]))
    print("executed actions: none")
    print(f"report: {report_path}")
    if args.json:
        print(json.dumps(plan, ensure_ascii=False))
    return EXIT_OK


def run_preflight(root: Path, cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    report = compute_preflight(root, cfg, args.target)
    if args.github_output:
        write_github_output(args.github_output, report["targets"])
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(render_preflight(report))
    if args.target == "auto" and not report["selectedTargets"]:
        return EXIT_FAILED
    if args.strict and not report["ready"]:
        return EXIT_FAILED
    return EXIT_OK


# ---------------------------------------------------------------------------
# Manual local evidence sweep / review (read-only)
# ---------------------------------------------------------------------------

ENVIRONMENT_BLOCK_MARKERS = (
    "missing required tool",
    "required check unavailable",
    "toolchain",
    "failed to launch",
    "failed to start",
    "timed out",
    "binary not found",
    "not found under",
    "run the build stage first",
    "package manager install",
    "keychain",
)


def resolve_evidence_dirs(raw_dirs: Sequence[str]) -> List[Path]:
    raw = list(raw_dirs or [])
    if not raw and os.environ.get("MACBOX_SDLC_OUTPUT_DIR"):
        raw = [os.environ["MACBOX_SDLC_OUTPUT_DIR"]]
    if not raw:
        raise HarnessError(
            "sweep/review requires --evidence-dir <dir> (repeatable) or MACBOX_SDLC_OUTPUT_DIR; "
            "it only reads existing out-of-repo Harness evidence and never runs checks.",
            EXIT_ERROR,
        )
    dirs: List[Path] = []
    seen = set()
    for item in raw:
        path = Path(item).expanduser().resolve()
        if not path.is_dir():
            raise HarnessError(f"evidence directory does not exist or is not a directory: {path}", EXIT_ERROR)
        key = str(path)
        if key not in seen:
            seen.add(key)
            dirs.append(path)
    return dirs


def scan_evidence_reports(evidence_dirs: Sequence[Path]) -> List[Path]:
    reports: List[Path] = []
    seen = set()
    for directory in evidence_dirs:
        for path in sorted(directory.rglob("report-*.json")):
            # Never ingest prior sweep outputs if the digest dir overlaps evidence.
            if path.name in ("report-sweep.json", "report-review.json"):
                continue
            resolved = str(path.resolve())
            if resolved in seen:
                continue
            seen.add(resolved)
            reports.append(path)
    return reports


def _step_label(step: Dict[str, Any]) -> str:
    return f"{step.get('target', '?')}/{step.get('name', '?')}"


def _step_log_path(report_path: Path, step: Dict[str, Any]) -> Optional[str]:
    log_rel = step.get("log")
    if not log_rel:
        return None
    return str((report_path.parent / str(log_rel)).resolve())


def make_sweep_issue(
    kind: str,
    title: str,
    detail: str,
    report_path: Path,
    steps: Optional[Sequence[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    paths = [str(report_path)]
    labels: List[str] = []
    for step in list(steps or [])[:3]:
        labels.append(_step_label(step))
        log_path = _step_log_path(report_path, step)
        if log_path and log_path not in paths:
            paths.append(log_path)
    entry: Dict[str, Any] = {
        "kind": kind,
        "title": title,
        "detail": detail,
        "report": str(report_path),
        "evidencePaths": paths,
    }
    if labels:
        entry["steps"] = labels
    return entry


def make_sweep_example(
    report_path: Path,
    step: Optional[Dict[str, Any]] = None,
    extra: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    paths = [str(report_path)]
    example: Dict[str, Any] = {"report": str(report_path), "evidencePaths": paths}
    if step is not None:
        example["step"] = _step_label(step)
        log_path = _step_log_path(report_path, step)
        if log_path:
            example["log"] = log_path
            paths.append(log_path)
        if step.get("note"):
            example["note"] = step.get("note")
        if step.get("status"):
            example["status"] = step.get("status")
    if extra:
        example.update(extra)
    return example


def is_environment_blocked_step(step: Dict[str, Any]) -> bool:
    if step.get("name") == "toolchain":
        return True
    note = str(step.get("note") or "").lower()
    return any(marker in note for marker in ENVIRONMENT_BLOCK_MARKERS)


def sorted_report_steps(report: Dict[str, Any]) -> Tuple[List[Dict[str, Any]], bool]:
    raw_steps = report.get("steps")
    if not isinstance(raw_steps, list):
        return [], False
    return [step for step in raw_steps if isinstance(step, dict)], True


def analyze_evidence_report(
    report_path: Path, report: Any
) -> Dict[str, Any]:
    issues: List[Tuple[int, Dict[str, Any]]] = []
    skip_examples: List[Dict[str, Any]] = []
    environment_examples: List[Dict[str, Any]] = []
    heavy_examples: List[Dict[str, Any]] = []
    anomalies: List[Dict[str, Any]] = []

    if not isinstance(report, dict):
        issues.append((5, make_sweep_issue(
            "invalid-report",
            "Evidence report is not a JSON object",
            f"Expected a JSON object in {report_path}.",
            report_path,
        )))
        return {
            "issues": issues,
            "skipExamples": skip_examples,
            "environmentExamples": environment_examples,
            "heavyExamples": heavy_examples,
            "anomalies": anomalies,
            "trace": {
                "report": str(report_path),
                "stage": "unknown",
                "status": "invalid",
                "exitCode": None,
                "targets": [],
                "counts": {},
                "steps": [],
                "error": "report is not a JSON object",
            },
        }

    stage = report.get("stage")
    steps, steps_are_list = sorted_report_steps(report)
    target_status = report.get("targetStatus") if isinstance(report.get("targetStatus"), dict) else {}
    counts = report.get("counts") if isinstance(report.get("counts"), dict) else {}
    heavy_optins = report.get("heavyOptIns") if isinstance(report.get("heavyOptIns"), dict) else {}
    status = report.get("status")
    exit_code = report.get("exitCode")
    selected_targets = report.get("selectedTargets")
    if not isinstance(selected_targets, list):
        selected_targets = list(target_status.keys())

    trace: Dict[str, Any] = {
        "report": str(report_path),
        "root": report.get("root"),
        "stage": stage if stage in ("verify", "build", "release") else "unknown",
        "profile": report.get("profile"),
        "platform": report.get("platform"),
        "status": report.get("mode") if stage == "release" else status,
        "exitCode": exit_code if stage != "release" else None,
        "targets": selected_targets,
        "counts": counts,
        "git": report.get("git"),
        "startedAt": report.get("startedAt"),
        "finishedAt": report.get("finishedAt") or report.get("generatedAt"),
        "steps": [
            {
                "target": step.get("target"),
                "name": step.get("name"),
                "kind": step.get("kind"),
                "required": step.get("required"),
                "status": step.get("status"),
                "exitCode": step.get("exitCode"),
                "durationSeconds": step.get("durationSeconds"),
                "log": step.get("log"),
                "note": step.get("note", ""),
            }
            for step in steps
        ],
    }

    git_meta = report.get("git") if isinstance(report.get("git"), dict) else {}
    if stage in ("verify", "build", "release") and (
        not report.get("root") or not git_meta.get("head")
    ):
        issues.append((2, make_sweep_issue(
            "missing-candidate-metadata",
            "Evidence is not bound to a worktree candidate",
            "Report must record its worktree root and git head so evidence from parallel "
            "worktrees/branches cannot be mistaken for another candidate.",
            report_path,
        )))

    if stage == "release":
        violations: List[str] = []
        mode = report.get("mode")
        executed = report.get("executedActions")
        if mode != "dry-run":
            violations.append(f"mode={mode!r} (expected 'dry-run')")
        if not isinstance(executed, list):
            violations.append(f"executedActions={executed!r} (expected [])")
        elif executed:
            violations.append(f"executedActions={executed!r} (expected [])")
        if report.get("executeDisabled") is False:
            violations.append("executeDisabled=false (must stay disabled by design)")
        if violations:
            issues.append((0, make_sweep_issue(
                "release-boundary",
                "Release boundary violated",
                "; ".join(violations)
                + " — the harness must never push, tag, publish or write cloud drives; "
                  "executable release is disabled by design.",
                report_path,
            )))
        return {
            "issues": issues,
            "skipExamples": skip_examples,
            "environmentExamples": environment_examples,
            "heavyExamples": heavy_examples,
            "anomalies": anomalies,
            "trace": trace,
        }

    if stage not in ("verify", "build"):
        issues.append((5, make_sweep_issue(
            "invalid-report",
            "Unsupported or missing report stage",
            f"stage={stage!r}; expected verify, build or release.",
            report_path,
        )))
    if not steps_are_list:
        issues.append((5, make_sweep_issue(
            "invalid-report",
            "Report lacks a steps list",
            "A complete local trace needs a steps list.",
            report_path,
        )))
    valid_statuses = ("passed", "passed_with_skips", "failed", "skipped")
    if status not in valid_statuses:
        issues.append((5, make_sweep_issue(
            "invalid-report",
            "Unknown run status",
            f"status={status!r}; expected one of {', '.join(valid_statuses)}.",
            report_path,
        )))

    passing = status in ("passed", "passed_with_skips")
    failed_steps = [step for step in steps if step.get("status") == "failed"]
    skipped_steps = [step for step in steps if step.get("status") == "skipped"]
    required_skipped = [
        step for step in skipped_steps if step.get("required", True)
    ]

    if passing and exit_code != 0:
        issues.append((1, make_sweep_issue(
            "status-exit-mismatch",
            "Passing status reported with non-zero exit code",
            f"status={status!r}, exitCode={exit_code!r}.",
            report_path,
        )))
    if status == "failed" and exit_code == 0:
        issues.append((1, make_sweep_issue(
            "status-exit-mismatch",
            "Failed status reported with exit code 0",
            "Failed runs must not look successful by exit code.",
            report_path,
        )))
    if status == "skipped" and exit_code == 0:
        issues.append((1, make_sweep_issue(
            "skip-as-pass",
            "Skipped run reported with success exit code",
            "Skipped is not a pass; it should exit 3 and say not a pass.",
            report_path,
        )))
    if status == "skipped" and (
        any(value == "passed" for value in target_status.values())
        or any(step.get("status") == "passed" for step in steps)
    ):
        issues.append((1, make_sweep_issue(
            "skip-as-pass",
            "Skipped report contains passed evidence",
            "A skipped run must not also claim passed targets or steps.",
            report_path,
            [step for step in steps if step.get("status") == "passed"],
        )))

    if status == "passed":
        skipped_targets = [target for target, value in target_status.items() if value == "skipped"]
        count_skipped = counts.get("skipped", 0) if isinstance(counts, dict) else 0
        if skipped_steps or skipped_targets or count_skipped:
            issues.append((1, make_sweep_issue(
                "skip-as-pass",
                "status=passed despite skipped evidence",
                f"skipped steps={len(skipped_steps)}, skipped targets={skipped_targets}, "
                f"counts.skipped={count_skipped}; skips are not passes and must use "
                "passed_with_skips or skipped.",
                report_path,
                skipped_steps,
            )))
    if passing and required_skipped:
        issues.append((1, make_sweep_issue(
            "skip-as-pass",
            "Required step skipped in a passing report",
            f"{len(required_skipped)} required step(s) were skipped; required checks cannot pass by skip.",
            report_path,
            required_skipped,
        )))
    if passing and failed_steps:
        issues.append((1, make_sweep_issue(
            "failed-step-in-passing-report",
            "Failed step present in a passing report",
            f"{len(failed_steps)} step(s) failed while report status={status!r}.",
            report_path,
            failed_steps,
        )))
    if passing:
        failed_targets = [target for target, value in target_status.items() if value == "failed"]
        if failed_targets:
            issues.append((1, make_sweep_issue(
                "failed-step-in-passing-report",
                "Failed target present in a passing report",
                f"targetStatus shows failed targets {failed_targets} while status={status!r}.",
                report_path,
            )))

    if stage == "verify" and passing:
        passed_targets = [target for target, value in target_status.items() if value == "passed"]
        if passed_targets:
            missing_smoke = [
                target for target in passed_targets
                if not any(
                    step.get("target") == target
                    and step.get("name") == "smoke"
                    and step.get("status") == "passed"
                    for step in steps
                )
            ]
        else:
            any_passed_step = any(step.get("status") == "passed" for step in steps)
            has_smoke = any(
                step.get("name") == "smoke" and step.get("status") == "passed"
                for step in steps
            )
            missing_smoke = ["(no passed target recorded)"] if any_passed_step and not has_smoke else []
        if missing_smoke:
            issues.append((2, make_sweep_issue(
                "missing-real-smoke",
                "Passing verify lacks passed real-smoke evidence",
                f"Missing passed smoke step for {missing_smoke}; real protocol/playback main flow "
                "must be exercised by the fast smoke, not skipped or mocked away.",
                report_path,
            )))

    heavy_steps = [step for step in steps if step.get("kind") == "heavy"]
    any_optin = any(bool(value) for value in heavy_optins.values())
    if heavy_steps and not any_optin:
        issues.append((2, make_sweep_issue(
            "heavy-step-without-opt-in",
            "Heavy step ran without recorded opt-in",
            "Heavy checks must be explicit opt-ins, not part of an unmarked default run.",
            report_path,
            heavy_steps,
        )))
    if any_optin:
        for key, value in heavy_optins.items():
            if value:
                heavy_examples.append(make_sweep_example(
                    report_path,
                    extra={"optIn": key},
                ))

    log_missing_steps: List[Dict[str, Any]] = []
    log_missing_detail: List[str] = []
    for step in steps:
        step_status = step.get("status")
        if step_status in ("failed", "skipped"):
            anomaly = make_sweep_example(report_path, step)
            anomalies.append(anomaly)
            if step_status == "skipped":
                skip_examples.append(anomaly)
            elif is_environment_blocked_step(step):
                environment_examples.append(anomaly)
            else:
                issues.append((3, make_sweep_issue(
                    "step-failed",
                    "Required check failed",
                    f"{_step_label(step)} failed"
                    + (f": {step.get('note')}" if step.get("note") else "."),
                    report_path,
                    [step],
                )))
        if step_status in ("passed", "failed"):
            log_rel = step.get("log")
            if not log_rel:
                log_missing_steps.append(step)
                log_missing_detail.append(f"{_step_label(step)} has no log path")
                continue
            log_path = report_path.parent / str(log_rel)
            if not log_path.is_file():
                log_missing_steps.append(step)
                log_missing_detail.append(f"{_step_label(step)} log missing: {log_path}")

    if log_missing_steps:
        issues.append((4, make_sweep_issue(
            "missing-evidence-log",
            "Step log evidence is missing",
            "; ".join(log_missing_detail[:3]),
            report_path,
            log_missing_steps,
        )))

    return {
        "issues": issues,
        "skipExamples": skip_examples,
        "environmentExamples": environment_examples,
        "heavyExamples": heavy_examples,
        "anomalies": anomalies,
        "trace": trace,
    }


def format_candidate_metadata(trace: Dict[str, Any]) -> str:
    git = trace.get("git") if isinstance(trace.get("git"), dict) else {}
    branch = git.get("branch") or "unknown"
    head = git.get("head") or "unknown"
    dirty_value = git.get("dirty")
    dirty = "yes" if dirty_value else ("no" if dirty_value is False else "unknown")
    root = trace.get("root") or "unknown"
    return f"candidate={branch}@{head} dirty={dirty} root={root}"


def render_sweep_digest(report: Dict[str, Any], max_traces: int = 10) -> str:
    lines: List[str] = [
        "# MacBox local Harness evidence sweep",
        "",
        "Manual, read-only review of local out-of-repo Harness evidence only. "
        "No external production traces (e.g. Langfuse) are read or fabricated; "
        "no Langfuse/Grok integration, no secrets collected, no external messages, "
        "no schedules, and no code/commit/push/PR actions.",
        "",
        f"- Generated: {report['generatedAt']}",
        f"- Living quality standard: {report['livingStandard']}",
        f"- Evidence reviewed: {report['reportsReviewed']} report(s) from "
        f"{len(report['evidenceDirs'])} directory(ies)",
        f"- Verdict: **{report['verdict']}**",
        "",
        "## Clear issues (max 3)",
    ]
    if not report["issues"]:
        lines.append("None.")
    else:
        for index, issue in enumerate(report["issues"], start=1):
            lines.append(f"{index}. **{issue['title']}** — {issue['detail']}")
            if issue.get("steps"):
                lines.append(f"   - Steps: {', '.join(issue['steps'])}")
            lines.append(f"   - Evidence: {', '.join(issue['evidencePaths'])}")
        if report.get("additionalClearIssueCount"):
            lines.append(
                f"- {report['additionalClearIssueCount']} additional clear issue(s) omitted "
                "(digest cap is 3)."
            )

    lines.extend(["", "## Gray areas for owner judgment (evidence only, no action taken)"])
    if not report["grayAreas"]:
        lines.append("None.")
    else:
        for area in report["grayAreas"]:
            lines.append(f"- **{area['question']}**")
            for example in area["examples"]:
                label = example.get("step") or example.get("optIn") or "run"
                note = example.get("note")
                lines.append(
                    f"  - Example ({label}): {', '.join(example['evidencePaths'])}"
                    + (f" — {note}" if note else "")
                )

    lines.extend(["", "## Trace summary"])
    if not report["traces"]:
        lines.append("No local Harness reports were found; this is **not All clear**.")
    else:
        for trace in report["traces"][:max_traces]:
            candidate = format_candidate_metadata(trace)
            if trace.get("stage") == "release":
                lines.append(
                    f"- release {trace.get('status')} ({candidate}) — {trace.get('report')}"
                )
                continue
            counts = trace.get("counts") or {}
            targets = ",".join(str(t) for t in (trace.get("targets") or [])) or "none"
            lines.append(
                f"- {trace.get('stage')} {trace.get('status')} "
                f"(exit={trace.get('exitCode')}, targets={targets}; "
                f"{counts.get('passed', 0)} passed, {counts.get('failed', 0)} failed, "
                f"{counts.get('skipped', 0)} skipped; {candidate}) — {trace.get('report')}"
            )
        if len(report["traces"]) > max_traces:
            lines.append(f"- ... {len(report['traces']) - max_traces} more trace(s) in the JSON report.")

    lines.extend(["", "## Limits"])
    lines.append(
        "Local Harness reports and referenced logs only; no production telemetry or external trace "
        "backend exists in this repo. Mechanical checks are a first pass; gray areas need owner "
        "judgment. No fixes, commits, pushes, PRs, external messages, or scheduled runs are performed."
    )
    lines.extend([
        "",
        f"Artifacts: report={report['reportFile']}, digest={report['digestFile']} "
        f"(under the sweep --output-dir).",
        "",
    ])
    return "\n".join(lines)


def run_sweep(root: Path, cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    evidence_dirs = resolve_evidence_dirs(getattr(args, "evidence_dir", []) or [])
    quality_cfg = cfg.get("quality") if isinstance(cfg.get("quality"), dict) else {}
    max_clear_issues = int(quality_cfg.get("max_clear_issues", 3))
    max_gray_examples = int(quality_cfg.get("max_gray_examples", 3))
    quality_doc = quality_cfg.get("doc", "docs/development/agent-quality.md")

    report_paths = scan_evidence_reports(evidence_dirs)
    traces: List[Dict[str, Any]] = []
    all_issues: List[Tuple[int, Dict[str, Any]]] = []
    skip_examples: List[Dict[str, Any]] = []
    environment_examples: List[Dict[str, Any]] = []
    heavy_examples: List[Dict[str, Any]] = []
    anomalies: List[Dict[str, Any]] = []

    for report_path in report_paths:
        try:
            report_data = json.loads(report_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            issue = make_sweep_issue(
                "invalid-report",
                "Evidence report could not be read as JSON",
                f"{report_path}: {exc}",
                report_path,
            )
            all_issues.append((5, issue))
            traces.append({
                "report": str(report_path),
                "stage": "unknown",
                "status": "invalid",
                "exitCode": None,
                "targets": [],
                "counts": {},
                "steps": [],
                "error": str(exc),
            })
            continue
        analysis = analyze_evidence_report(report_path, report_data)
        all_issues.extend(analysis["issues"])
        skip_examples.extend(analysis["skipExamples"])
        environment_examples.extend(analysis["environmentExamples"])
        heavy_examples.extend(analysis["heavyExamples"])
        anomalies.extend(analysis["anomalies"])
        traces.append(analysis["trace"])

    gray_areas: List[Dict[str, Any]] = []
    if skip_examples:
        gray_areas.append({
            "id": "skipped-steps",
            "question": "Are these skips expected for this work, and were they clearly treated as not a pass?",
            "examples": skip_examples[:max_gray_examples],
        })
    if heavy_examples:
        gray_areas.append({
            "id": "heavy-opt-ins",
            "question": "Were these heavier checks intentional for this evidence rather than an accidental default run?",
            "examples": heavy_examples[:max_gray_examples],
        })
    if environment_examples:
        gray_areas.append({
            "id": "environment-blocked",
            "question": "Do these failed checks look like local environment blockers (not product regressions) that should be retried in a provisioned environment?",
            "examples": environment_examples[:max_gray_examples],
        })

    all_issues.sort(key=lambda item: (item[0], item[1].get("report", ""), item[1].get("title", "")))
    clear_issues = [issue for _, issue in all_issues]
    shown_issues = clear_issues[:max_clear_issues]
    additional_issue_count = max(0, len(clear_issues) - len(shown_issues))

    if not report_paths:
        status = "no_evidence"
        verdict = "No local Harness evidence found — not All clear"
        exit_code = EXIT_SKIPPED
    elif clear_issues:
        status = "issues_found"
        verdict = f"{len(clear_issues)} clear issue(s) found"
        exit_code = EXIT_FAILED
    elif gray_areas:
        status = "needs_owner_review"
        verdict = f"No clear issues; {len(gray_areas)} gray area(s) need owner judgment"
        exit_code = EXIT_OK
    else:
        status = "all_clear"
        verdict = "All clear"
        exit_code = EXIT_OK

    output_dir = resolve_output_dir(args.output_dir)
    generated = now_iso()
    report: Dict[str, Any] = {
        "schemaVersion": 1,
        "stage": "sweep",
        "mode": "local-evidence",
        "generatedAt": generated,
        "root": str(root),
        "livingStandard": quality_doc,
        "evidenceDirs": [str(directory) for directory in evidence_dirs],
        "reportsReviewed": len(report_paths),
        "externalTraces": False,
        "externalIntegrations": [],
        "sideEffects": [],
        "status": status,
        "verdict": verdict,
        "exitCode": exit_code,
        "counts": {
            "reports": len(report_paths),
            "clearIssueCount": len(clear_issues),
            "additionalClearIssueCount": additional_issue_count,
            "grayAreas": len(gray_areas),
            "anomalySamples": len(anomalies[:5]),
        },
        "issues": shown_issues,
        "additionalClearIssueCount": additional_issue_count,
        "grayAreas": gray_areas,
        "traces": traces,
        "anomalySample": anomalies[:5],
        "limits": [
            "Local Harness reports and referenced logs only; no external production trace backend is used or fabricated.",
            "Mechanical checks are a first pass; gray areas require owner judgment.",
            "No automatic fixes, code changes, commits, pushes, PRs, external messages, or schedules.",
        ],
        "reportFile": "report-sweep.json",
        "digestFile": "digest-sweep.md",
    }
    report_path = output_dir / report["reportFile"]
    digest_path = output_dir / report["digestFile"]
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    digest = render_sweep_digest(report)
    digest_path.write_text(digest, encoding="utf-8")
    print(digest)
    print(f"report: {report_path}")
    print(f"digest: {digest_path}")
    if args.json:
        print(json.dumps(report, ensure_ascii=False))
    return exit_code


def build_parser() -> argparse.ArgumentParser:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument(
        "--root",
        default=None,
        help="repository root (defaults to the parent of scripts/sdlc)",
    )
    common.add_argument(
        "--target",
        choices=("auto", "swift", "electron", "both"),
        default="auto",
        help="target selection; auto detects desktop/package.json and Swift project markers (default)",
    )
    common.add_argument(
        "--platform",
        choices=("auto", "host", "macos", "windows", "linux"),
        default="auto",
        help="must match the host platform for verify/build (no cross-build)",
    )
    common.add_argument(
        "--output-dir",
        default=None,
        help="artifact/log/report directory outside the repository (default: temp dir)",
    )
    common.add_argument("--json", action="store_true", help="also print a machine-readable JSON report")

    parser = argparse.ArgumentParser(
        description="MacBox lightweight SDLC harness (preflight / verify / build / release / sweep)",
    )
    sub = parser.add_subparsers(dest="stage", required=True)

    p_pre = sub.add_parser("preflight", parents=[common], help="detect targets and toolchains only")
    p_pre.add_argument(
        "--github-output",
        default=None,
        help="append swift/electron target booleans for GitHub Actions",
    )
    p_pre.add_argument("--strict", action="store_true", help="exit 1 when selected targets are not ready")

    p_verify = sub.add_parser(
        "verify",
        parents=[common],
        help="fast default: preflight + type/static + core unit + build + one real smoke",
    )
    p_verify.add_argument("--profile", choices=("fast",), default="fast")
    p_verify.add_argument("--with-ui", action="store_true", help="heavy opt-in: run UI test suite")
    p_verify.add_argument("--with-real-matrix", action="store_true",
                          help="heavy opt-in: run full live real-source matrix")
    p_verify.add_argument("--with-full-xcresult", action="store_true",
                          help="heavy opt-in: full XCUITest xcresult/attachment export (requires --with-ui)")
    p_verify.add_argument("--with-cloud-write", action="store_true",
                          help="heavy opt-in: cloud-drive write probe (requires MACBOX_SDLC_CLOUD_WRITE_CONFIRM=1)")
    p_verify.add_argument("--smoke-timeout", type=float, default=60.0,
                          help="seconds to wait for the real smoke probe/timeout (default 60; Swift compile allows at least 90s)")

    p_build = sub.add_parser("build", parents=[common],
                             help="compile the host platform target; packaging is opt-in")
    p_build.add_argument("--package", action="store_true",
                         help="heavy opt-in: run the target platform package script (Electron)")

    p_release = sub.add_parser("release", parents=[common],
                               help="release dry-run only; never pushes/tags/publishes/writes cloud")
    p_release.add_argument("--dry-run", action="store_true",
                           help="explicit dry-run (default; no side effects)")
    p_release.add_argument("--execute", action="store_true",
                           help="intentionally refused: executable release is disabled by design")

    p_sweep = sub.add_parser(
        "sweep",
        aliases=["review"],
        parents=[common],
        help="manual read-only local evidence sweep/review -> short digest (no checks run)",
    )
    p_sweep.add_argument(
        "--evidence-dir",
        action="append",
        default=[],
        help="out-of-repo Harness output directory containing report-*.json (repeatable; "
             "defaults to MACBOX_SDLC_OUTPUT_DIR when set)",
    )
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if getattr(args, "execute", False) and getattr(args, "dry_run", False):
        parser.error("--dry-run and --execute are mutually exclusive")
    if args.root:
        root = Path(args.root).expanduser().resolve()
    else:
        # scripts/sdlc/harness.py -> repo root when run inside the repo; tests pass --root.
        root = Path(__file__).resolve().parents[2]
    if not root.is_dir():
        print(f"[error] repository root does not exist: {root}", file=sys.stderr)
        return EXIT_ERROR
    try:
        cfg = load_config()
        if args.stage == "preflight":
            return run_preflight(root, cfg, args)
        if args.stage == "verify":
            return run_verify(root, cfg, args)
        if args.stage == "build":
            return run_build(root, cfg, args)
        if args.stage == "release":
            return run_release(root, cfg, args)
        if args.stage in ("sweep", "review"):
            return run_sweep(root, cfg, args)
        raise HarnessError(f"unknown stage: {args.stage}")
    except HarnessError as exc:
        print(f"[error] {exc}", file=sys.stderr)
        return exc.exit_code


if __name__ == "__main__":
    sys.exit(main())
