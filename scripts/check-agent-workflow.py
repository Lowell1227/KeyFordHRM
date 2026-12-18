"""Offline checks for HRM project guidance. Python 3.11+, no SDK or model call."""
import argparse
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import tomllib

ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / ".codex"
MEMORY = ROOT / "docs/project-memory.md"
MODULES = ("workbench", "personnel", "performance", "recruitment", "payroll", "administration")


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def read(path):
    require(path.is_file(), f"Missing {path.relative_to(ROOT)}")
    return path.read_text(encoding="utf-8")


def routing():
    config = tomllib.loads(read(CONFIG / "config.toml"))
    require(set(config) == {"agents"}, "Only project subagent defaults belong here")
    roles = {}
    for file in sorted((CONFIG / "agents").glob("hrm_*.toml")):
        role = tomllib.loads(read(file))
        require(set(role) == {"name", "description", "developer_instructions", "model",
                             "model_reasoning_effort"} and all(role.values()), f"Invalid {file.name}")
        require(file.stem == role["name"], f"Name mismatch {file.name}")
        roles[file.stem] = role
    guide = read(ROOT / "AGENTS.md")
    require(roles and all(name in guide for name in roles), "Missing role in AGENTS.md")
    require(set(re.findall(r"`(hrm_\w+)`", guide)) == set(roles), "Check role references")
    print("Routing:", ", ".join(roles))
    return roles


def memory():
    index = read(MEMORY)
    modules = [MEMORY.parent / "modules" / f"{name}.md" for name in MODULES]
    require(all(f"(modules/{p.name})" in index for p in modules), "Missing module link")
    archive = MEMORY.with_name("project-memory.archive-e0380280.md")
    require(f"({archive.name})" in index, "Missing archive link")
    old = read(archive)
    # Check the original Git blob after normalizing checkout line endings.
    blob = subprocess.check_output(["git", "hash-object", "--stdin"], cwd=ROOT,
                                   input=old.encode("utf-8")).decode().strip()
    require(blob == "0c76ff94b39eb6d6a707a49b2b53aa2dd2ec2f7a", "Historical snapshot changed")
    for file in [MEMORY, archive, ROOT / "AGENTS.md", *modules]:
        for link in re.findall(r"\]\(([^)]+)\)", read(file)):
            rel = link.split("#")[0]
            if rel and not re.match(r"^[a-zA-Z]+:", rel):
                require((file.parent / rel).exists(), f"Broken link in {file.name}: {rel}")
    print(f"History intact. Characters: old {len(old)}, index {len(index)}, "
          f"index + largest module {len(index) + max(len(read(p)) for p in modules)}")


def cli_check(roles):
    # Only the project files are copied. No account, tokens, hooks, or live workspace.
    with tempfile.TemporaryDirectory(prefix="hrm-codex-") as temp:
        project, home = Path(temp) / "fixture", Path(temp) / "home"
        home.mkdir()
        subprocess.run(["git", "init", "-q", str(project)], check=True)
        (home / "config.toml").write_text(f"[projects.'{project}']\ntrust_level='trusted'\n", encoding="utf-8")
        (project / ".codex/agents").mkdir(parents=True)
        for relative in ["AGENTS.md", ".codex/config.toml", *[f".codex/agents/{name}.toml" for name in roles]]:
            shutil.copyfile(ROOT / relative, project / relative)
        keep = {"path", "systemroot", "localappdata", "appdata", "userprofile", "tmp", "temp",
                "pathext", "comspec", "windir", "homedrive", "homepath"}
        env = {k: v for k, v in os.environ.items() if k.lower() in keep}
        env["CODEX_HOME"] = str(home)
        for args in (["app-server", "--strict-config", "--print-startup-config"],
                     ["debug", "prompt-input", "HRM offline role check"]):
            result = subprocess.run(["codex", *args], cwd=project, env=env, timeout=30, capture_output=True)
            require(result.returncode == 0, f"Codex CLI check failed: {' '.join(args)}")
        prompt = result.stdout.decode("utf-8")
        for name, role in roles.items():
            start = prompt.find(role["description"])
            entry = prompt[start:start + 400]
            require(start >= 0 and role["model"] in entry and role["model_reasoning_effort"] in entry,
                    f"CLI did not expose model and effort for {name}")
        print("Codex CLI exposed all project roles in the isolated prompt.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cli", action="store_true", help="Also validate using local Codex CLI")
    options = parser.parse_args()
    agents = routing()
    memory()
    if options.cli:
        cli_check(agents)
