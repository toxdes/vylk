"""Bridge yesb's Docker publisher until it exposes the pushed image digest."""
import json
import os
import re
import subprocess
import tempfile
import time
import tomllib
from pathlib import Path


def checked_digest(value):
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", value):
        raise ValueError("Invalid image digest")
    return value


def inspect_digest(ref):
    result = subprocess.run(
        ["docker", "buildx", "imagetools", "inspect", ref, "--format", "{{.Manifest.Digest}}"],
        capture_output=True, text=True,
    )
    if result.returncode:
        if result.stderr.strip().endswith(f"{ref}: not found"):
            return None
        raise RuntimeError(result.stderr.strip())
    return checked_digest(result.stdout.strip())


def build(config):
    with tempfile.TemporaryDirectory() as directory:
        metadata = Path(directory) / "image.json"
        subprocess.run([
            "docker", "buildx", "build", "--pull", "--target", "prebuilt",
            "--platform", ",".join(config["build"]["platforms"]),
            "--file", "Dockerfile.runtime", "--metadata-file", str(metadata),
            "--output", f"type=image,name={config['docker']['image']},push-by-digest=true,push=true",
            "artifacts",
        ], check=True)
        return checked_digest(json.loads(metadata.read_text())["containerimage.digest"])


def publish(config, version, sha):
    image = config["docker"]["image"]
    tag = f"{image}:{version}"
    existing = inspect_digest(tag)
    digest = existing or build(config)
    ref = f"{image}@{digest}"
    if not existing:
        subprocess.run(["cosign", "sign", "--yes", ref], check=True)
    identity = f"https://github.com/toxdes/vylk/.github/workflows/release.yml@refs/tags/v{version}"
    verify = [
        "cosign", "verify", "--certificate-identity", identity,
        "--certificate-oidc-issuer", "https://token.actions.githubusercontent.com",
        "--certificate-github-workflow-sha", sha, ref,
    ]
    # Docker Hub can take time to list a new signature. Cosign exits 10 if none is visible.
    delays = iter((2, 4, 8, 16, 30) if not existing else ())
    while True:
        try:
            subprocess.run(verify, check=True)
            break
        except subprocess.CalledProcessError as error:
            delay = next(delays, None)
            if error.returncode != 10 or delay is None:
                raise
            print(f"Signature not visible yet. Retrying verification in {delay}s.", flush=True)
            time.sleep(delay)
    if inspect_digest(tag) != existing:
        raise RuntimeError(f"{tag} changed during publication")
    tags = [] if existing else [tag]
    if config["docker"].get("publish_latest"):
        tags.append(f"{image}:latest")
    for target in tags:
        subprocess.run(["docker", "buildx", "imagetools", "create", "-t", target, ref], check=True)
        if inspect_digest(target) != digest:
            raise RuntimeError(f"{target} does not point to the verified image")


if __name__ == "__main__":
    config = tomllib.loads(Path("release.toml").read_text())
    version = Path(config["project"]["version_file"]).read_text().strip()
    if os.environ["GITHUB_REF"] != f"refs/tags/v{version}":
        raise SystemExit("Tag does not match VERSION")
    publish(config, version, os.environ["GITHUB_SHA"])
