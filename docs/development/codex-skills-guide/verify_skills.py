"""在临时目录中验证 Codex App Server 的技能发现范围。仅使用 Python 3 标准库。"""
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from threading import Timer

LEVELS = ("workspace", "my-project", "frontend", "src")
# 场景、要初始化的 Git 根目录、自定义根标记、预期返回的层级
CASES = (
    ("inner", (1,), None, (1, 2, 3)),
    ("outer", (0,), None, (0, 1, 2, 3)),
    ("none", (), None, (3,)),
    ("nested", (0, 1), None, (1, 2, 3)),
    ("custom", (), ["package.json"], (2, 3)),
    ("nearer", (1,), [".git", "package.json"], (2, 3)),
    ("empty", (1,), [], (3,)),
)


def add_skill(root, name):
    target = root / ".agents" / "skills" / name / "SKILL.md"
    target.parent.mkdir(parents=True)
    target.write_text(f"---\nname: {name}\ndescription: Scope test.\n---\nTest only.\n",
                      encoding="utf-8")


def list_skills(cwd, env):
    messages = (
        {"id": 1, "method": "initialize", "params": {
            "clientInfo": {"name": "scope-check", "version": "1.0"}}},
        {"method": "initialized", "params": {}},
        {"id": 2, "method": "skills/list", "params": {
            "cwds": [str(cwd)], "forceReload": True}},
    )
    with subprocess.Popen(["codex", "app-server"], cwd=cwd, env=env,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          text=True) as proc:
        watchdog = Timer(30, proc.kill)
        watchdog.start()
        try:
            for message in messages:
                print(json.dumps(message), file=proc.stdin, flush=True)
                if "id" not in message:
                    continue
                for line in proc.stdout:
                    response = json.loads(line)
                    if response.get("id") == message["id"]:
                        if "error" in response:
                            raise RuntimeError(response["error"])
                        break
                else:
                    raise RuntimeError("App Server 提前退出或等待响应超过 30 秒")
            result = response["result"]["data"][0]
            if result["errors"]:
                raise RuntimeError(result["errors"])
            return result["skills"]
        finally:
            watchdog.cancel()
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()


def run_case(base, git_roots, markers):
    home = base / "user" / ".codex"
    home.mkdir(parents=True)
    env = {key: os.environ[key] for key in ("PATH", "TMPDIR", "LANG", "SystemRoot")
           if key in os.environ}
    env.update(HOME=str(home.parent), CODEX_HOME=str(home), GIT_CONFIG_NOSYSTEM="1")
    if markers is not None:
        (home / "config.toml").write_text(
            f"project_root_markers = {json.dumps(markers)}\n", encoding="utf-8")
    paths = tuple(base.joinpath(*LEVELS[:i + 1]) for i in range(len(LEVELS)))
    for i, path in enumerate(paths):
        add_skill(path, "probe-" + LEVELS[i])
        if i in git_roots:
            subprocess.run(["git", "init", "--quiet", str(path)], check=True, env=env, cwd=base, timeout=10)
    (paths[2] / "package.json").write_text("{}\n", encoding="utf-8")
    add_skill(paths[1] / "backend", "probe-sibling")
    add_skill(paths[2], "probe-duplicate")
    add_skill(paths[3], "probe-duplicate")
    rows = list_skills(paths[3], env)
    names = {s["name"] for s in rows if s["scope"] == "repo" and s["enabled"]}
    levels = tuple(i for i, level in enumerate(LEVELS) if "probe-" + level in names)
    duplicates = {s["path"] for s in rows if s["name"] == "probe-duplicate"
                  and s["scope"] == "repo" and s["enabled"]}
    return levels, len(duplicates), "probe-sibling" in names


def main():
    subprocess.run(["codex", "--version"], check=True)
    print("case", *LEVELS, "duplicates", "sibling", sep="\t")
    mismatches = 0
    with TemporaryDirectory() as tmp:
        for case, roots, markers, expected in CASES:
            actual, count, sibling = run_case(Path(tmp).resolve() / case, roots, markers)
            print(case, *("yes" if i in actual else "no" for i in range(4)),
                  count, sibling, sep="\t", flush=True)
            if actual != expected or count != len(set(expected) & {2, 3}) or sibling:
                mismatches += 1
                print(f"注意：{case} 与基准不同，请核对版本和实际路径。")
    if mismatches:
        raise SystemExit(f"存在 {mismatches} 组差异。")


if __name__ == "__main__":
    main()
