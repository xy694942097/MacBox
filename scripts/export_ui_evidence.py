#!/usr/bin/env python3
"""Copy xcresult attachments into readable TestEvidence/screenshots and logs."""
from __future__ import annotations

import json
import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXPORT = ROOT / "TestEvidence" / "xcresult-attachments"
SCREENSHOTS = ROOT / "TestEvidence" / "screenshots"
LOGS = ROOT / "TestEvidence" / "logs"
MANIFEST = EXPORT / "manifest.json"

if not MANIFEST.exists():
    raise SystemExit(0)

SCREENSHOTS.mkdir(parents=True, exist_ok=True)
LOGS.mkdir(parents=True, exist_ok=True)

manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
entries = []
for test in manifest:
    for attachment in test.get("attachments", []):
        entries.append(attachment)

for attachment in entries:
    exported = attachment.get("exportedFileName")
    suggested = attachment.get("suggestedHumanReadableName") or attachment.get("name") or ""
    if not exported:
        continue
    source = EXPORT / exported
    if not source.exists():
        continue
    name = Path(suggested).name
    if not name:
        name = exported
    # XCTest appends `_0_<UUID>` before the extension when exporting attachments.
    name = re.sub(r"_\d+_[0-9A-Fa-f-]{36}(?=\.[^.]+$)", "", name)
    lower = name.lower()
    if lower.endswith(".png") or lower.endswith(".jpg"):
        shutil.copy2(source, SCREENSHOTS / name)
    elif lower.endswith(".log") or lower.endswith(".txt"):
        shutil.copy2(source, LOGS / name)

print(f"Exported {len(entries)} attachments to {SCREENSHOTS} and {LOGS}")
