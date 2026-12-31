#!/usr/bin/env python3
import argparse
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

TARGETS = (
    ("linux", "amd64", ""),
    ("linux", "arm64", ""),
    ("darwin", "amd64", ""),
    ("darwin", "arm64", ""),
    ("windows", "amd64", ".exe"),
)
STATIC = Path("internal/web/static")
# Release binaries embed minified assets as Brotli and gzip copies; a plain
# `go build ./cmd/vylk` keeps embedding the sources for development.
ASSET_SCRIPT = Path("frontend/build-assets.js")
STYLES = Path("frontend/styles/app.scss")

ARCHIVE_TARGETS = {
    ("darwin", "amd64"): ("macos", "amd64", "vylk"),
    ("darwin", "arm64"): ("macos", "arm64", "vylk"),
    ("windows", "amd64"): ("windows", "amd64", "vylk.exe"),
}


def stage_release_module(workdir):
    """Copy the Go module to workdir with built web assets in place of the sources."""
    bun = shutil.which("bun")
    if not bun:
        raise SystemExit("bun is required to build release assets; install it and retry.")
    print("building web assets...", flush=True)
    subprocess.run([bun, "install", "--frozen-lockfile"], check=True)
    workdir = Path(workdir)
    for name in ("go.mod", "go.sum"):
        shutil.copy2(name, workdir / name)
    for name in ("acknowledgements", "cmd"):
        shutil.copytree(name, workdir / name)
    shutil.copytree(
        "internal",
        workdir / "internal",
        ignore=lambda directory, _names: (
            _names if Path(directory) == STATIC else []
        ),
    )
    subprocess.run(
        [bun, str(ASSET_SCRIPT), str(STATIC), str(STYLES), str(workdir / STATIC)],
        check=True,
    )
    return workdir


def build_binary(os_name, arch, version, output, upx, module_dir):
    """Build one target binary from module_dir and return its path."""
    if (os_name, arch) not in {(target[0], target[1]) for target in TARGETS}:
        raise ValueError(f"unsupported target combination: {os_name}/{arch}")
    output = Path(output).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    env = os.environ.copy()
    env["GOOS"] = os_name
    env["GOARCH"] = arch
    env["CGO_ENABLED"] = "0"
    ldflags = f"-s -w -X vylk/internal/server.version={version}"
    cmd = [
        "go",
        "build",
        "-trimpath",
        "-ldflags",
        ldflags,
        "-o",
        str(output),
        "./cmd/vylk",
    ]
    print(f"building {output.name}...", end=" ", flush=True)
    result = subprocess.run(
        cmd, env=env, cwd=module_dir, capture_output=True, text=True, check=False
    )
    if result.returncode != 0:
        print("FAILED")
        print(result.stderr)
        raise SystemExit(1)
    print("ok")

    if upx and os_name == "linux":
        temporary = output.with_name(output.name + ".tmp")
        print("  compressing...", end=" ", flush=True)
        subprocess.run([upx, "-q", "-o", str(temporary), str(output)], check=True)
        os.replace(temporary, output)
        size = output.stat().st_size
        print(f"{size // 1024}K")
    return output


def archive_binary(binary, platform, arch, member, version, output_dir):
    """Place one binary in a Homebrew/direct-download-friendly ZIP."""
    archive = output_dir / f"vylk-{version}-{platform}-{arch}.zip"
    print(f"archiving {archive.name}...", end=" ", flush=True)
    # Keep the ZIP epoch and Unix executable mode stable across release retries.
    entry = zipfile.ZipInfo(member)
    entry.create_system = 3
    entry.external_attr = 0o100755 << 16
    entry.compress_type = zipfile.ZIP_DEFLATED
    with zipfile.ZipFile(archive, "w") as file:
        with binary.open("rb") as source, file.open(entry, "w") as target:
            shutil.copyfileobj(source, target)
    print("ok")


def build_all(version, output_dir, upx, module_dir):
    """Build every supported target and archive non-Linux binaries."""
    output_dir.mkdir(parents=True, exist_ok=True)
    binaries = {}
    for os_name, arch, _extension in TARGETS:
        name = f"vylk_{os_name}_{arch}_{version}"
        if os_name == "windows":
            name += ".exe"
        binaries[(os_name, arch)] = build_binary(
            os_name, arch, version, output_dir / name, upx, module_dir
        )

    for (os_name, arch), (platform, archive_arch, member) in ARCHIVE_TARGETS.items():
        archive_binary(
            binaries[(os_name, arch)],
            platform,
            archive_arch,
            member,
            version,
            output_dir,
        )
        if os_name == "darwin":
            binaries[(os_name, arch)].unlink()


def target_output(args, version):
    """Return the requested single-target output path."""
    if args.output:
        return Path(args.output)
    extension = ".exe" if args.target_os == "windows" else ""
    name = f"vylk_{args.target_os}_{args.target_arch}_{version}{extension}"
    return Path(args.output_dir) / name


def project_version():
    """Use Docker's VERSION argument when supplied, otherwise VERSION file."""
    return os.environ.get("VERSION") or Path("VERSION").read_text().strip()


def main():
    parser = argparse.ArgumentParser(
        description="Build Vylk binaries and direct-download archives."
    )
    parser.add_argument(
        "--all",
        action="store_true",
        help="Build every supported target (the default).",
    )
    parser.add_argument(
        "--target-os",
        choices=sorted({target[0] for target in TARGETS}),
        help="Build one target OS for a packaging stage.",
    )
    parser.add_argument(
        "--target-arch",
        choices=sorted({target[1] for target in TARGETS}),
        help="Build one target architecture for a packaging stage.",
    )
    parser.add_argument(
        "--output-dir",
        default="dist",
        help="Directory for all-target output (default: dist).",
    )
    parser.add_argument(
        "--output",
        help="Output path for single-target mode.",
    )
    parser.add_argument(
        "--upx",
        choices=("auto", "never", "required"),
        default="auto",
        help="UPX policy for Linux binaries (default: auto).",
    )
    args = parser.parse_args()

    if bool(args.target_os) != bool(args.target_arch):
        parser.error("--target-os and --target-arch must be provided together")
    if args.all and args.target_os:
        parser.error("--all cannot be combined with single-target options")
    if args.output and not args.target_os:
        parser.error("--output requires single-target options")

    version = project_version()
    upx = None if args.upx == "never" else shutil.which("upx")
    if args.upx == "required" and not upx:
        parser.error("--upx required but UPX was not found")
    if args.target_os and (args.target_os, args.target_arch) not in {
        (target[0], target[1]) for target in TARGETS
    }:
        parser.error(
            f"unsupported target combination: {args.target_os}/{args.target_arch}"
        )
    with tempfile.TemporaryDirectory(prefix="vylk-release-") as workdir:
        module_dir = stage_release_module(workdir)
        if args.target_os:
            build_binary(
                args.target_os,
                args.target_arch,
                version,
                target_output(args, version),
                upx,
                module_dir,
            )
        else:
            build_all(version, Path(args.output_dir), upx, module_dir)


if __name__ == "__main__":
    sys.exit(main())
