#!/usr/bin/env python3
"""Write acknowledgements/: one file per project whose code ships in Vylk, with its licenses.

The Go modules linked into the release binaries and the npm packages bundled into the
browser app come with license files of their own. The Go standard library and projects
copied in by hand are listed in MANUAL; their files are edited by hand and left alone here.
With --check, the script changes nothing and fails when the folder is out of date.
"""

from __future__ import annotations

import importlib.util
import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / "acknowledgements"
MANUAL = ("feather.txt", "go.txt", "marked.txt", "seclists.txt", "temml.txt")
LICENSE_FILE = re.compile(r"^(licen[cs]e|copying|notice|patents)", re.IGNORECASE)
# The first license whose phrases all appear names a project's license.
SIGNATURES = (
    ("Apache-2.0", ("Apache License", "Version 2.0")),
    ("MIT", ("Permission is hereby granted, free of charge",)),
    ("ISC", ("Permission to use, copy, modify, and/or distribute",)),
    ("BSD-3-Clause", ("Redistribution and use in source and binary forms", "Neither the name")),
    ("BSD-2-Clause", ("Redistribution and use in source and binary forms",)),
)
REGENERATE = "Run python3 .github/scripts/acknowledgements.py to update acknowledgements/."


class AcknowledgementsError(ValueError):
    """Raised when a shipped project's license cannot be read or named."""


@dataclass(frozen=True)
class Project:
    name: str
    version: str
    source: str
    used_by: str
    # (file name, text) for each license file, main license first.
    texts: tuple[tuple[str, str], ...]

    @property
    def file_name(self) -> str:
        return self.name.replace("@", "").replace("/", "-") + ".txt"

    def render(self) -> str:
        lines = [
            f"Project: {self.name}",
            f"Version: {self.version}",
            f"License: {license_of(self.name, self.texts[0][1])}",
            f"Source: {self.source}",
            f"Used by: {self.used_by}",
        ]
        for name, text in self.texts:
            lines += ["", f"--- {name} ---", "", normalized(text)]
        return "\n".join(lines) + "\n"


def normalized(text: str) -> str:
    lines = text.split("\n")
    return "\n".join(line.rstrip() for line in lines).strip("\n")


def license_of(project: str, text: str) -> str:
    for spdx, phrases in SIGNATURES:
        if all(phrase in text for phrase in phrases):
            return spdx
    raise AcknowledgementsError(f"{project}: unrecognized license; name it in SIGNATURES")


def license_texts(project: str, folder: Path) -> tuple[tuple[str, str], ...]:
    names = sorted(
        (path.name for path in folder.iterdir() if path.is_file() and LICENSE_FILE.match(path.name)),
        key=lambda name: (not name.upper().startswith("LICEN"), name),
    )
    if not names:
        raise AcknowledgementsError(f"{project}: no license file in {folder}")
    return tuple((name, (folder / name).read_text(encoding="utf-8")) for name in names)


def go(*args: str, env: dict[str, str] | None = None) -> str:
    return subprocess.run(
        ["go", *args], cwd=ROOT, env=env, check=True, capture_output=True, text=True
    ).stdout


def release_targets() -> list[tuple[str, str]]:
    spec = importlib.util.spec_from_file_location("build", ROOT / "build.py")
    build = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(build)
    return [(goos, goarch) for goos, goarch, _extension in build.TARGETS]


def go_projects() -> list[Project]:
    # A module that any release target links ships.
    modules: dict[str, tuple[str, str]] = {}
    template = "{{with .Module}}{{if not .Main}}{{.Path}}\t{{.Version}}\t{{.Dir}}{{end}}{{end}}"
    for goos, goarch in release_targets():
        env = {**os.environ, "GOOS": goos, "GOARCH": goarch, "CGO_ENABLED": "0"}
        for line in go("list", "-deps", "-f", template, "./cmd/vylk", env=env).splitlines():
            if line:
                path, version, folder = line.split("\t")
                modules[path] = (version, folder)
    projects = [
        Project(path, version, f"https://pkg.go.dev/{path}@{version}", "the server", license_texts(path, Path(folder)))
        for path, (version, folder) in modules.items()
    ]
    return projects


def npm_projects() -> list[Project]:
    projects: dict[str, Project] = {}

    def add(name: str) -> None:
        if name in projects:
            return
        folder = ROOT / "node_modules" / name
        manifest = json.loads((folder / "package.json").read_text())
        version = manifest["version"]
        source = f"https://www.npmjs.com/package/{name}/v/{version}"
        projects[name] = Project(name, version, source, "the browser app", license_texts(name, folder))
        for dependency in manifest.get("dependencies", {}):
            add(dependency)

    for name in json.loads((ROOT / "package.json").read_text()).get("dependencies", {}):
        add(name)
    return list(projects.values())


def expected_files() -> dict[str, str]:
    files = {project.file_name: project.render() for project in [*go_projects(), *npm_projects()]}
    clash = sorted(set(files) & set(MANUAL))
    if clash:
        raise AcknowledgementsError(f"generated files would replace hand-kept ones: {', '.join(clash)}")
    return files


def differences(folder: Path, expected: dict[str, str]) -> list[str]:
    found = {path.name: path.read_text(encoding="utf-8") for path in folder.glob("*.txt")}
    problems = [f"missing hand-kept file {name}" for name in MANUAL if name not in found]
    problems += [f"missing {name}" for name in sorted(set(expected) - set(found))]
    problems += [f"out of date {name}" for name in sorted(expected) if name in found and found[name] != expected[name]]
    problems += [f"not shipped {name}" for name in sorted(set(found) - set(expected) - set(MANUAL))]
    return problems


def write(folder: Path, expected: dict[str, str]) -> None:
    for path in folder.glob("*.txt"):
        if path.name not in expected and path.name not in MANUAL:
            path.unlink()
    for name, text in expected.items():
        (folder / name).write_text(text, encoding="utf-8")


def main(argv: list[str]) -> int:
    check = argv == ["--check"]
    if argv and not check:
        print("usage: acknowledgements.py [--check]", file=sys.stderr)
        return 2
    try:
        expected = expected_files()
    except (AcknowledgementsError, OSError, subprocess.CalledProcessError) as error:
        print(f"acknowledgements: {error}", file=sys.stderr)
        return 1
    if not check:
        write(FOLDER, expected)
        return 0
    problems = differences(FOLDER, expected)
    for problem in problems:
        print(f"acknowledgements: {problem}", file=sys.stderr)
    if problems:
        print(REGENERATE, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
