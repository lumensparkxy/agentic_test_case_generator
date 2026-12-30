#!/usr/bin/env python3
"""Prepare a local journey audit, collect intake evidence and rank confirmed findings."""

import argparse
from collections import Counter
import json
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory, mkdtemp
from urllib.parse import quote

from verification.browser import settings
from verification.process import execute
from verification.run import environment
from verification.server import vite

ROOT = Path(__file__).resolve().parents[1]
JOURNEYS = ("Home and projects", "Inputs", "Review", "Deliver", "Settings and integrations", "Keyboard and reflow")
PROFILE_STEPS = {"ci frontend": "p1", "full offline": "default", "check frontend": None}
FIELDS = ("id", "priority", "journey", "title", "steps", "expected", "actual", "impact", "action", "evidence")


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def create(path, data):
    with path.open("x", encoding="utf-8") as output:
        json.dump(data, output, indent=2, ensure_ascii=False)
        output.write("\n")


def prepare(run):
    path = run / "audit.json"
    if not path.exists():
        create(path, {"coverage": dict.fromkeys(JOURNEYS, "Not explored"), "findings": [], "resolved": []})
    print(f"Edit {path}")
    print("Finding fields:", ", ".join(FIELDS))
    print("Retest against earlier observations:")
    for item in sorted(history(run).values(), key=rank):
        if not item["resolved"]:
            print(item["priority"], item["id"], item["title"], item["last_seen"])
            print("  ", item["steps"])


def probe(root, run):
    output = Path(mkdtemp(dir=run, prefix="intake-"))
    print(f"Intake evidence: {output}", flush=True)
    with TemporaryDirectory() as home:
        env = environment(Path(home)) | settings("workspace")
        frontend = root / "frontend"
        with vite(frontend, env, output / "vite.log") as url:
            command = ["node", str(frontend / "e2e/audit-intake.mjs")]
            if execute(command, output, env | {"E2E_BASE_URL": url}):
                raise RuntimeError("Intake probe failed. Record a coverage gap and inspect diagnostics.")
    print(json.dumps(read(output / "intake.json"), indent=2))


def history(run):
    # One immutable delta per verification run. A missing ID is never a resolution.
    previous = {}
    for path in sorted((run.parent / "journey-history").glob("*.json")):
        if path.stem < run.name:
            previous.update(read(path)["changes"])
    return previous


def rank(item):
    return item["priority"], item["id"]


def validate(item, run, fields):
    if not isinstance(item, dict) or item.keys() != set(fields):
        raise ValueError(f"Expected exactly {', '.join(fields)}")
    for key in fields:
        value = item[key]
        if key == "evidence":
            if not isinstance(value, list) or not value:
                raise ValueError("Supply at least one evidence file")
            for name in value:
                if not isinstance(name, str) or Path(name).is_absolute() or ".." in Path(name).parts:
                    raise ValueError("Use relative evidence paths under this run")
                path = (run / name).resolve()
                if not path.is_relative_to(run) or not path.is_file() or not path.stat().st_size:
                    raise ValueError(f"Missing or invalid evidence: {name}")
        elif not isinstance(value, str) or not value.strip():
            raise ValueError(f"Missing {key}")
    if not re.fullmatch(r"[a-z][a-z0-9-]*", item["id"]):
        raise ValueError("Use a stable lowercase slug as the finding ID")


def reconcile(run, notes, previous):
    if not isinstance(notes, dict) or notes.keys() != {"coverage", "findings", "resolved"} or set(notes["coverage"]) != set(JOURNEYS):
        raise ValueError("Use the coverage, findings and resolved fields from prepare")
    if not isinstance(notes["coverage"], dict) or not all(isinstance(note, str) and note.strip() for note in notes["coverage"].values()):
        raise ValueError("Describe each journey or mark it as not explored")
    changes = {}
    for resolving, entries in ((False, notes["findings"]), (True, notes["resolved"])):
        if not isinstance(entries, list):
            raise ValueError("findings and resolved must be arrays")
        for item in entries:
            validate(item, run, ("id", "retest", "evidence") if resolving else FIELDS)
            key = item["id"]
            if key in changes:
                raise ValueError(f"Combine duplicate observations for {key}")
            old = previous.get(key)
            if resolving:
                if not old or old["resolved"]:
                    raise ValueError(f"Cannot resolve {key} without an open observation")
                changes[key] = {**old, "resolved": True, "retest": item["retest"], "retest_evidence": item["evidence"]}
            else:
                if item["priority"] not in ("P0", "P1", "P2", "P3") or item["journey"] not in JOURNEYS:
                    raise ValueError(f"Invalid priority or journey for {key}")
                changes[key] = {**item, "resolved": False, "last_seen": run.name, "first_seen": old["first_seen"] if old else run.name}
            if notes["coverage"][changes[key]["journey"]].strip().casefold() == "not explored":
                raise ValueError(f"Describe the exploratory coverage for {key}")
    return changes


def verification(summary):
    profile = summary["profile"]
    lines = [f"## Offline verification · {profile}", ""]
    profiles = set()
    incomplete = summary["exit_code"] != 0
    skipped, executed = set(), set()
    for step in summary["steps"]:
        if step["status"] != "passed":
            lines.append(f"- **{step['name']}** — {step['status']}")
            incomplete = True
        if not step["name"].startswith("Playwright "):
            continue
        tests = step.get("tests")
        if not tests:
            incomplete = True
            continue
        profiles.add(step["name"].split()[-1])
        skipped.update(tests["skipped"])
        executed.update(tests["passed"] + tests["flaky"])
        counts = ", ".join(f"{len(tests[key])} {key}" for key in ("passed", "failed", "flaky", "skipped"))
        lines.append(f"- {step['name']} — {counts}")
        incomplete |= bool(tests["failed"]) or not (tests["passed"] or tests["flaky"])
        for result in ("failed", "flaky"):
            lines.extend(f"  - {result} `{case}`" for case in tests[result])
    first = PROFILE_STEPS[profile]
    if first:
        missing = {first, "workspace", "continuation"} - profiles
        if missing:
            lines.append("- No results for " + ", ".join(sorted(missing)))
        incomplete |= bool(missing) or not any(s["name"] == "Browser profile coverage" and s["status"] == "passed" for s in summary["steps"])
    else:
        lines.append("- Scoped spec only. Other journeys remain unverified by this command.")
        incomplete |= not profiles
    if skipped - executed:
        incomplete = True
        lines.append(f"- Skipped without a successful run in another profile — {len(skipped - executed)}")
    elif skipped:
        lines.append("- All skipped cases ran successfully in another profile.")
    if executed:
        lines += ["", f"Distinct browser cases with a successful run, including retries — {len(executed)}"]
    if incomplete:
        lines[2:2] = ["**Incomplete verification. Investigate missing or failed checks separately from product findings.**", ""]
    lines += ["", "Excluded from verification — " + ", ".join(summary["excluded"]), "", "[Verification summary](summary.json)"]
    return lines


def links(paths):
    return " · ".join(f"[Evidence {i}]({quote(name)})" for i, name in enumerate(paths, 1))


def report(run, summary, record=False):
    notes = read(run / "audit.json")
    previous = history(run)
    changes = reconcile(run, notes, previous)
    source = summary["source"]
    state = {True: "local changes", False: "clean checkout", None: "unknown checkout state"}[source["dirty"]]
    lines = [
        "# User journey audit",
        "",
        f"Run `{run.name}` · revision `{source['commit']}` · {state}",
        "",
        "## Confirmed this run",
        "",
    ]
    ordered = sorted(changes.values(), key=rank)
    confirmed = [item for item in ordered if not item["resolved"]]
    if confirmed:
        counts = Counter(item["priority"] for item in confirmed)
        lines += [" · ".join(f"**P{i}** {counts[f'P{i}']}" for i in range(4)), "", "| Priority | Journey | Finding |", "| --- | --- | --- |"]
        for item in confirmed:
            title = item["title"].replace("|", r"\|")
            lines.append(f"| {item['priority']} | {item['journey']} | {title} |")
        lines.append("")
    else:
        lines.append("No confirmed findings recorded this run.")
    for item in confirmed:
        key = item["id"]
        status = "New" if key not in previous else "Reopened" if previous[key]["resolved"] else "Reproduced"
        lines.extend(
            [
                f"### {item['priority']} · {item['title']}",
                "",
                f"{item['journey']} · {status} · `{key}`",
                "",
                item["impact"],
                "",
                *[
                    f"- **{label}** — {item[field]}"
                    for label, field in (("Reproduce", "steps"), ("Expected", "expected"), ("Observed", "actual"), ("Next step", "action"))
                ],
                "",
                links(item["evidence"]),
                "",
            ]
        )
    pending = [item for key, item in previous.items() if key not in changes and not item["resolved"]]
    if pending:
        lines += ["## Earlier findings awaiting retest", ""]
        for item in sorted(pending, key=rank):
            last = item["last_seen"]
            previous_report = run.parent / last / "journeys.md"
            reference = f"[{last}](../{last}/journeys.md)" if previous_report.is_file() else f"`{last}`"
            lines.append(f"- {item['priority']} · {item['title']} · `{item['id']}` · last seen {reference}")
    if len(ordered) > len(confirmed):
        lines += ["", "## Resolved by retest", ""]
    for item in ordered:
        if item["resolved"]:
            lines.append(f"- {item['title']} · `{item['id']}` — {item['retest']} · {links(item['retest_evidence'])}")
    lines += ["", "## Exploratory coverage", "", *[f"- **{key}** — {notes['coverage'][key]}" for key in JOURNEYS], "", *verification(summary)]
    destination = run / "journeys.md"
    folder = run.parent / "journey-history"
    archive = folder / f"{run.name}.json"
    if archive.exists() or (record and any(path.stem > run.name for path in folder.glob("*.json"))):
        raise ValueError("Record runs once in chronological order. This run or a later one is already recorded.")
    destination.write_text("\n".join(lines) + "\n", encoding="utf-8")
    if record:
        folder.mkdir(exist_ok=True)
        create(archive, {"source": source, "changes": changes})
    print(destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for action, help_text in (
        ("prepare", "Create a worksheet and list prior findings"),
        ("probe", "Observe workspace intake locally"),
        ("report", "Write ranked Markdown"),
    ):
        command = commands.add_parser(action, help=help_text)
        command.add_argument("run", type=Path, help="verification-results/<run> from scripts/verify.py")
        if action == "report":
            command.add_argument("--record", action="store_true", help="Save this reviewed run in local memory")
    args = parser.parse_args()
    try:
        run = args.run.resolve()
        if run.parent != ROOT / "verification-results" or not re.fullmatch(r"\d{8}-\d{6}-[\w-]+", run.name):
            raise ValueError("Expected a verification run directory in this checkout")
        summary = read(run / "summary.json")
        if summary["profile"] not in PROFILE_STEPS:
            raise ValueError("Use full --offline, ci frontend or check --area frontend")
        if args.action == "prepare":
            prepare(run)
        elif args.action == "probe":
            probe(ROOT, run)
        else:
            report(run, summary, args.record)
    except (ValueError, TypeError, AttributeError, KeyError, OSError, RuntimeError, subprocess.SubprocessError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
