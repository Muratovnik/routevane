"""Run Routevane's commit checks against the tree Git will commit."""

import argparse
import os
from pathlib import Path
import subprocess
import sys
import tempfile


DEV = ["pwsh", "-NoLogo", "-NoProfile", "-File", "tools/dev.ps1"]
GO_ROOTS = ("cmd/", "internal/", "sdk/", "examples/")
RECORD_NAME = "routevane-staged-check"


def git(root, *arguments, env=None, data=None):
    return subprocess.check_output(["git", *arguments], cwd=root, env=env, input=data)


def git_text(root, *arguments):
    return os.fsdecode(git(root, *arguments)).rstrip("\r\n")


def candidate(root):
    base = git_text(root, "rev-parse", "--verify", "HEAD")
    tree = git_text(root, "write-tree")
    return base, tree


def record_bytes(base, tree):
    return f"routevane-staged-check-v1 {base} {tree}\n".encode("ascii")


def command(args, root, env=None):
    subprocess.run(args, cwd=root, env=env, check=True)


def scratch(root):
    parent = root / "tmp"
    if parent.is_symlink() or parent.resolve() != parent:
        raise ValueError(f"Staged checks require an unlinked scratch directory: {parent}")
    git(root, "check-ignore", "--quiet", "--", "tmp/staged-check-probe")
    parent.mkdir(exist_ok=True)
    return tempfile.TemporaryDirectory(prefix="staged-check-", dir=parent)


def verify(root, record, base, tree, checks):
    # The committed audit runs against the candidate index. A candidate can
    # update the audit without controlling the audit of its own changes.
    with scratch(root) as directory:
        audit = Path(directory) / "relkit.ps1"
        for file in (audit, audit.with_suffix(".pin")):
            file.write_bytes(git(root, "show", f"{base}:.github/{file.name}"))
        command(["pwsh", "-NoProfile", "-File", audit, "audit", "--staged"], root)
    if not checks:
        check_tree(root, tree, checks)
    elif not record.is_file() or record.read_bytes() != record_bytes(base, tree):
        raise ValueError(
            "Staged checks are missing, stale or invalid for this commit. "
            "Stage the intended contents and run: git show HEAD:tools/check_staged.py | python -"
        )

    if candidate(root) != (base, tree):
        raise ValueError("The index changed during staged checks. Retry the commit.")


def child_environment(root):
    local_git = git(root, "rev-parse", "--local-env-vars").decode("ascii").splitlines()
    env = {name: value for name, value in os.environ.items() if name not in local_git}
    env["GOWORK"] = "off"
    env.setdefault("PLAYWRIGHT_BROWSERS_PATH", str(root / ".cache" / "browsers"))
    return env


def checkout(root, snapshot, tree, env):
    object_format = git_text(root, "rev-parse", "--show-object-format")
    objects = git_text(root, "rev-parse", "--path-format=absolute", "--git-path", "objects")
    command(["git", "init", "--quiet", "--template=", f"--object-format={object_format}", snapshot], root, env)
    # The temporary repository can read the original object store. Its index
    # and files belong to this run, including all outputs of the checks.
    checkout_env = {**env, "GIT_ALTERNATE_OBJECT_DIRECTORIES": objects}
    git(snapshot, "read-tree", tree, env=checkout_env)
    git(snapshot, "checkout-index", "--all", "--ignore-skip-worktree-bits", env=checkout_env)


def go_checks(paths):
    if any(path in ("go.mod", "go.sum") or path.startswith("tools/") and path.endswith(".go") for path in paths):
        return [["check-go"]]
    relevant = [path for path in paths if path.startswith(GO_ROOTS)]
    if not relevant:
        return []
    if any(not path.endswith(".go") for path in relevant):
        return [["check-go"]]
    packages = sorted({f"./{path.rsplit('/', 1)[0]}" for path in relevant})
    return [["check-go", "-GoPackage", package] for package in packages]


def applicable_checks(root, base, tree):
    changed = git(root, "diff", "--name-only", "-z", "--no-renames", base, tree)
    paths = [os.fsdecode(path) for path in changed.split(b"\0") if path]
    checks = []
    if any(path.startswith(("tools/", ".githooks/")) for path in paths):
        checks.append(["doctor"])
    checks.extend(go_checks(paths))
    if any(path.startswith("web/") for path in paths):
        checks.append(["check-web"])
    if any(path.startswith("desktop/") for path in paths):
        checks.append(["check-desktop"])
    return checks


def check_tree(root, tree, checks):
    with scratch(root) as directory:
        snapshot = Path(directory) / "source"
        env = child_environment(root)
        checkout(root, snapshot, tree, env)
        command([sys.executable, "tools/check_repository.py"], snapshot, env)
        web = ["check-web"] in checks
        desktop = ["check-desktop"] in checks
        if web or desktop:
            # Desktop also uses the web package's pinned Prettier.
            npm = "npm.cmd" if os.name == "nt" else "npm"
            install = [npm, "ci", "--offline", "--no-audit", "--no-update-notifier"]
            command(install, snapshot / "web", env)
            if desktop:
                command(install, snapshot / "desktop", env)
        for check in checks:
            command([*DEV, *check], snapshot, env)


def prepare(root, record, base, tree, checks):
    record.unlink(missing_ok=True)
    check_tree(root, tree, checks)
    if candidate(root) != (base, tree):
        raise ValueError("The index changed during staged checks. Prepare the new candidate.")
    with tempfile.NamedTemporaryFile(dir=record.parent, delete=False) as pending:
        temporary = Path(pending.name)
        pending.write(record_bytes(base, tree))
    try:
        temporary.replace(record)
    finally:
        temporary.unlink(missing_ok=True)
    print(f"Recorded successful checks for staged tree {tree}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("prepare", "verify"), nargs="?", default="prepare")
    action = parser.parse_args().action
    try:
        root = Path(git_text(Path.cwd(), "rev-parse", "--show-toplevel")).resolve()
        if os.environ.get("GIT_INDEX_FILE"):
            os.environ["GIT_INDEX_FILE"] = str(root / os.environ["GIT_INDEX_FILE"])
        base, tree = candidate(root)
        record = Path(git_text(root, "rev-parse", "--path-format=absolute", "--git-path", RECORD_NAME))
        checks = applicable_checks(root, base, tree)
        if action == "verify":
            verify(root, record, base, tree, checks)
        else:
            prepare(root, record, base, tree, checks)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f"Staged checks: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
