#!/usr/bin/env python3
"""Create a GitHub release and notify configured deployment hooks."""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import logging
import os
import re
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Iterable
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin, urlparse
from urllib.request import HTTPRedirectHandler, Request, build_opener, urlopen

from check_release_notes import ReleaseNotesError, check_release_notes, parse_releases

TAG_PATTERN = re.compile(r"^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
HOOK_PREFIX = "VYLK_DEPLOY_HOOK_"
HOOK_URL_SUFFIX = "_URL"
INSTALLATION_NOTES = (
    "## Installation\n"
    "Check [install instructions](https://vylk.app/docs/#install).\n"
)
MAX_RETRIES = 5
RETRY_DELAY_SECONDS = 5 * 60
REQUEST_TIMEOUT_SECONDS = 30

logger = logging.getLogger("release-deploy")


class ReleaseError(RuntimeError):
    """Raised when a release cannot be validated or created."""


class HookError(RuntimeError):
    """Raised when a deployment hook fails all attempts."""


class HTTPSPostRedirectHandler(HTTPRedirectHandler):
    """Follow only secure redirects that preserve the hook's POST request."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if code not in (307, 308):
            return None
        source = urlparse(req.full_url)
        target = urlparse(newurl)
        if (
            source.scheme != "https"
            or target.scheme != "https"
            or not target.netloc
        ):
            return None
        request_headers = {
            name: value
            for name, value in req.header_items()
            if name.lower() not in {"content-length", "host"}
        }
        return Request(
            newurl,
            data=req.data,
            headers=request_headers,
            origin_req_host=req.origin_req_host,
            unverifiable=True,
            method=req.get_method(),
        )


@dataclass(frozen=True)
class Hook:
    name: str
    url: str


def run_git(*args: str) -> str:
    result = subprocess.run(
        ["git", *args], capture_output=True, text=True, check=False
    )
    if result.returncode:
        raise ReleaseError(result.stderr.strip() or f"git {' '.join(args)} failed")
    return result.stdout.strip()


def parse_release_tag(tag: str) -> tuple[int, int, int]:
    match = TAG_PATTERN.fullmatch(tag)
    if not match:
        raise ReleaseError(f"{tag!r} is not a stable vX.Y.Z release tag")
    return tuple(int(part) for part in match.groups())


def select_previous_tag(current_tag: str, candidates: Iterable[str]) -> str | None:
    current_version = parse_release_tag(current_tag)
    previous = []
    for candidate in candidates:
        if candidate == current_tag:
            continue
        try:
            version = parse_release_tag(candidate)
        except ReleaseError:
            continue
        if version < current_version:
            previous.append((version, candidate))
    return max(previous, default=(None, None))[1]


def latest_stable_tag(candidates: Iterable[str]) -> str | None:
    stable = []
    for candidate in candidates:
        try:
            stable.append((parse_release_tag(candidate), candidate))
        except ReleaseError:
            continue
    return max(stable, default=(None, None))[1]


def ensure_not_older_than_latest(tag: str, candidates: Iterable[str]) -> None:
    latest = latest_stable_tag(candidates)
    if latest and parse_release_tag(tag) < parse_release_tag(latest):
        raise ReleaseError(
            f"tag {tag} is older than stable tag {latest}; "
            "use the deliberate rollback workflow to redeploy an older version"
        )


def previous_release_tag(tag: str, commit: str) -> str | None:
    tags = run_git("tag", "--merged", commit, "--list", "v*").splitlines()
    return select_previous_tag(tag, tags)


def ensure_release_notes(tag: str) -> None:
    """Stop the deploy hooks when main cannot announce this release.

    The lander reads releases.md from main at build time, so a missing section
    would deploy a stale banner. The pull request check catches this earlier,
    this guard covers releases that bypass it.
    """
    markdown = run_git("show", "origin/main:releases.md")
    if not re.search(rf"^## {re.escape(tag)}$", markdown, re.MULTILINE):
        raise ReleaseError(
            f"releases.md on main has no section for {tag}; "
            "add one before the release can be announced"
        )


def validate_tag(
    tag: str, commit: str, *, allow_rollback: bool = False
) -> tuple[str, str | None]:
    version = parse_release_tag(tag)
    try:
        run_git("merge-base", "--is-ancestor", commit, "origin/main")
    except ReleaseError as error:
        raise ReleaseError(f"tag {tag} does not point to a commit on main") from error

    committed_version = run_git("show", f"{commit}:VERSION")
    expected_version = ".".join(str(part) for part in version)
    if committed_version != expected_version:
        raise ReleaseError(
            f"tag {tag} expects VERSION {expected_version}, found {committed_version}"
        )
    if not allow_rollback:
        main_tags = run_git("tag", "--merged", "origin/main", "--list", "v*")
        ensure_not_older_than_latest(tag, main_tags.splitlines())
    return committed_version, previous_release_tag(tag, commit)


class GitHubAPI:
    def __init__(self, token: str, repository: str, api_url: str) -> None:
        self._token = token
        self.repository = repository
        self._api_url = api_url.rstrip("/")

    def request(self, method: str, path: str, payload: dict | None = None) -> tuple[int, dict]:
        body = None if payload is None else json.dumps(payload).encode()
        request = Request(
            urljoin(
                f"{self._api_url}/",
                f"repos/{self.repository}/{path.lstrip('/')}"
            ),
            data=body,
            method=method,
            headers={
                "Accept": "application/vnd.github+json",
                "Authorization": f"Bearer {self._token}",
                "Content-Type": "application/json",
                "X-GitHub-Api-Version": "2022-11-28",
            },
        )
        try:
            with urlopen(request, timeout=REQUEST_TIMEOUT_SECONDS) as response:
                response_body = response.read().decode()
                return response.status, json.loads(response_body or "{}")
        except HTTPError as error:
            response_body = error.read().decode()
            details = json.loads(response_body or "{}")
            if error.code == 404:
                return error.code, details
            raise ReleaseError(
                f"GitHub API {method} {path} returned HTTP {error.code}"
            ) from error
        except (URLError, TimeoutError, OSError) as error:
            raise ReleaseError(f"GitHub API {method} {path} failed") from error

    def release_for_tag(self, tag: str) -> dict | None:
        status, body = self.request("GET", f"releases/tags/{tag}")
        if status == 404:
            return None
        return body

    def create_release(self, tag: str, commit: str, name: str, body: str) -> dict:
        status, response = self.request(
            "POST",
            "releases",
            {
                "tag_name": tag,
                "target_commitish": commit,
                "name": name,
                "body": body,
                "draft": False,
                "prerelease": False,
                "generate_release_notes": False,
                "make_latest": "legacy",
            },
        )
        if status != 201:
            raise ReleaseError(f"GitHub release API returned HTTP {status}")
        return response


def render_release_notes(
    markdown: str, tag: str, previous_tag: str | None, repository: str
) -> str:
    entry = parse_releases(markdown.rstrip() + "\n").get(tag)
    if not entry or not entry.description.strip():
        raise ReleaseNotesError(f"Missing release description for {tag}")
    body = f"{INSTALLATION_NOTES}\n## What's Changed\n\n{entry.description}\n"
    if previous_tag:
        body += (
            f"\n**Full Changelog**: https://github.com/{repository}/compare/"
            f"{previous_tag}...{tag}\n"
        )
    return body


def ensure_release(
    api: GitHubAPI, tag: str, commit: str, previous_tag: str | None
) -> dict:
    existing = api.release_for_tag(tag)
    if existing:
        logger.info("release %s already exists; reusing it", tag)
        return existing
    markdown = run_git("show", f"{commit}:releases.md")
    body = render_release_notes(markdown, tag, previous_tag, api.repository)
    return api.create_release(tag, commit, tag, body)


def configured_hooks(environment: dict[str, str] | None = None) -> list[Hook]:
    values = os.environ if environment is None else environment
    hooks = []
    for variable, value in values.items():
        if not (
            variable.startswith(HOOK_PREFIX)
            and variable.endswith(HOOK_URL_SUFFIX)
            and value.strip()
        ):
            continue
        name = variable[len(HOOK_PREFIX) : -len(HOOK_URL_SUFFIX)]
        url = value.strip()
        parsed = urlparse(url)
        if not name or parsed.scheme != "https" or not parsed.netloc:
            raise ReleaseError(f"{variable} must contain a valid HTTPS URL")
        hooks.append(Hook(name=name, url=url))
    return sorted(hooks, key=lambda hook: hook.name)


def post_json(url: str, payload: dict) -> int:
    request = Request(
        url,
        data=json.dumps(payload).encode(),
        method="POST",
        headers={"Content-Type": "application/json", "Accept": "application/json"},
    )
    idempotency_key = payload.get("idempotency_key")
    if idempotency_key:
        request.add_header("Idempotency-Key", idempotency_key)
    try:
        opener = build_opener(HTTPSPostRedirectHandler())
        with opener.open(request, timeout=REQUEST_TIMEOUT_SECONDS) as response:
            response.read(4096)
            return response.status
    except HTTPError as error:
        return error.code
    except (URLError, TimeoutError, OSError) as error:
        raise HookError("request failed") from error


def dispatch_hook(
    hook: Hook,
    payload: dict,
    request: Callable[[str, dict], int] = post_json,
    sleep: Callable[[float], None] = time.sleep,
) -> None:
    for attempt in range(MAX_RETRIES + 1):
        try:
            status = request(hook.url, payload)
            if 200 <= status < 300:
                logger.info("hook %s succeeded on attempt %d", hook.name, attempt + 1)
                return
            reason = f"HTTP {status}"
        except HookError as error:
            reason = str(error)
        if attempt == MAX_RETRIES:
            raise HookError(f"hook {hook.name} failed after {attempt + 1} attempts ({reason})")
        logger.warning(
            "hook %s failed (%s); retrying in %d seconds",
            hook.name,
            reason,
            RETRY_DELAY_SECONDS,
        )
        sleep(RETRY_DELAY_SECONDS)


def dispatch_hooks(
    hooks: list[Hook],
    payload: dict,
    request: Callable[[str, dict], int] = post_json,
    sleep: Callable[[float], None] = time.sleep,
) -> None:
    failures = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(hooks)) as executor:
        futures = {
            executor.submit(dispatch_hook, hook, payload, request, sleep): hook
            for hook in hooks
        }
        for future in concurrent.futures.as_completed(futures):
            hook = futures[future]
            try:
                future.result()
            except HookError as error:
                failures.append(str(error))
                logger.error("%s", error)
    if failures:
        raise HookError("; ".join(sorted(failures)))


def release_target(environment: dict[str, str]) -> tuple[str, str, bool]:
    event_name = environment.get("GITHUB_EVENT_NAME", "push")
    if event_name == "workflow_dispatch":
        if environment.get("VYLK_MODE") != "rollback":
            raise ReleaseError("manual deployment requires rollback mode")
        if environment.get("GITHUB_REF") != "refs/heads/main":
            raise ReleaseError("manual rollback must be dispatched from main")
        tag = environment.get("VYLK_ROLLBACK_TAG", "").strip()
        confirmation = environment.get("VYLK_ROLLBACK_CONFIRMATION", "")
        if not tag or confirmation != f"ROLLBACK {tag}":
            raise ReleaseError(
                "manual rollback requires the exact ROLLBACK <tag> confirmation"
            )
        parse_release_tag(tag)
        commit = run_git("rev-parse", "--verify", f"refs/tags/{tag}^{{commit}}")
        return tag, commit, True
    if event_name == "push":
        return (
            environment.get("GITHUB_REF_NAME", ""),
            environment.get("GITHUB_SHA", ""),
            False,
        )
    raise ReleaseError(f"unsupported release event {event_name}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("validate", "release", "deploy"))
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")

    try:
        if os.getenv("GITHUB_EVENT_NAME") == "workflow_dispatch" and os.getenv("VYLK_MODE") == "validate":
            if args.command != "validate" or os.getenv("VYLK_ROLLBACK_TAG") or os.getenv("VYLK_ROLLBACK_CONFIRMATION"):
                raise ReleaseError("validation cannot deploy, publish or accept rollback inputs")
            tag = "v" + Path("VERSION").read_text().strip()
            parse_release_tag(tag)
            check_release_notes(Path("releases.md").read_text(), tag)
            logger.info("validated release candidate %s", tag)
            return 0

        tag, commit, rollback = release_target(os.environ)
        repository = os.environ.get("GITHUB_REPOSITORY", "")

        if not tag or not commit or not repository:
            raise ReleaseError("GitHub tag, commit and repository are required")

        version, previous_tag = validate_tag(
            tag, commit, allow_rollback=rollback
        )
        ensure_release_notes(tag)

        if args.command == "validate":
            logger.info("validated %s at %s", tag, commit)
            return 0

        if args.command == "release":
            if rollback:
                raise ReleaseError("rollback cannot create releases")

            token = os.environ.get("GITHUB_TOKEN", "")
            if not token:
                raise ReleaseError("GITHUB_TOKEN is required")

            api = GitHubAPI(
                token,
                repository,
                os.environ.get("GITHUB_API_URL", "https://api.github.com"),
            )
            ensure_release(api, tag, commit, previous_tag)
            return 0

        hooks = configured_hooks()
        if not hooks:
            raise ReleaseError("no VYLK_DEPLOY_HOOK_<NAME>_URL secrets are configured")

        key = f"release:{tag}:{commit}"
        if rollback:
            run_id = os.getenv("GITHUB_RUN_ID")
            if not run_id:
                raise ReleaseError("GITHUB_RUN_ID is required for rollback")
            key = f"rollback:{tag}:{commit}:{run_id}"

        dispatch_hooks(
            hooks,
            {
                "event": "release",
                "version": version,
                "tag": tag,
                "commit": commit,
                "repository": repository,
                "ref": f"refs/tags/{tag}",
                "idempotency_key": key,
            },
        )
    except (ReleaseError, HookError, ReleaseNotesError) as error:
        logger.error("%s", error)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
