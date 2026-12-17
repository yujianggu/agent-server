"""复现 Codex App Server 0.172.0 的同名技能注入测试。仅使用 Python 3 标准库。"""
import json
import os
import queue
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

TAGS = ("root", "src", "user", "legacy")
LAYOUTS = (("root",), ("root", "src"), ("src", "user"), ("user", "legacy"), TAGS)
NAME = "scope-probe"


def cases(layout, paths):
    """每行给出输入方式、文本、结构化选择和预期的正文标记集合。"""
    mention = "$" + NAME
    yield "name", mention, (), layout if len(layout) == 1 else ()
    if layout == TAGS:
        yield "plain", "Hello", (), ()
        yield "text-path", f"请读取并使用 {paths['src']}", (), ()
        for tag in TAGS:
            yield tag, mention, (tag,), (tag,)
        yield "root+src", mention, ("root", "src"), ("root", "src")
        yield "src+root", mention, ("src", "root"), ("root", "src")


def marker(tag):
    return f"BODY_MARKER_{tag}_END"


class Receiver(BaseHTTPRequestHandler):
    """仅记录测试标记，不保存请求正文，也不向其他地址转发。"""

    def log_message(self, *args):
        return  # 避免将 HTTP 请求信息写进实验输出

    def do_POST(self):
        self.connection.settimeout(10)
        size = int(self.headers.get("Content-Length", "0"))
        if self.path != "/v1/responses" or not 0 < size <= 16 * 1024 * 1024:
            self.send_error(400)
            return
        if self.headers.get("Content-Encoding", "identity") != "identity":
            self.send_error(415)
            return
        body = json.loads(self.rfile.read(size))
        data = json.dumps((body["input"], body.get("instructions")))
        self.server.observed.put(tuple(t for t in TAGS if marker(t) in data))
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        self.wfile.write(b'event: response.completed\n'
                         b'data: {"type":"response.completed","response":'
                         b'{"id":"resp_test","status":"completed","output":[]}}\n\n')


def prepare(base, layout, port):
    home = base / "user"
    codex = home / ".codex"
    src = base / "project" / "src"
    codex.mkdir(parents=True)
    src.mkdir(parents=True)
    env = {"HOME": str(home), "CODEX_HOME": str(codex), "PATH": os.environ["PATH"],
           "GIT_CONFIG_NOSYSTEM": "1"}
    subprocess.run(["git", "init", "--quiet", str(src.parent)], cwd=base, env=env,
                   check=True, timeout=10)
    roots = {"root": src.parent / ".agents", "src": src / ".agents",
             "user": home / ".agents", "legacy": codex}
    paths = {t: str(roots[t] / "skills" / NAME / "SKILL.md") for t in layout}
    for tag, filename in paths.items():
        path = Path(filename)
        path.parent.mkdir(parents=True)
        path.write_text(f"---\nname: {NAME}\ndescription: Scope test {tag}\n---\n"
                        f"{marker(tag)}\n", encoding="utf-8")
    config = f'''model_provider = "localtest"
model = "gpt-5.4"
[features]
shell_snapshot = false
[model_providers.localtest]
name = "Local Test"
base_url = "http://127.0.0.1:{port}/v1"
wire_api = "responses"
[projects.{json.dumps(str(src.parent), ensure_ascii=False)}]
trust_level = "trusted"
'''
    (codex / "config.toml").write_text(config, encoding="utf-8")
    return src, paths, env


def messages(proc):
    for line in proc.stdout:
        yield json.loads(line)
    raise RuntimeError("App Server 提前退出或请求超时")


def rpc(proc, method, params, request_id=None):
    request = {"method": method, "params": params}
    if request_id is not None:
        request["id"] = request_id
    print(json.dumps(request), file=proc.stdin, flush=True)
    if request_id is not None:
        for reply in messages(proc):
            if reply.get("id") == request_id:
                if "error" in reply:
                    raise RuntimeError(reply["error"])
                return reply["result"]


def verify_catalog(proc, src, paths):
    rpc(proc, "initialize", {"clientInfo": {"name": "scope-test", "version": "1.0"}}, 1)
    rpc(proc, "initialized", {})
    query = {"cwds": [str(src)], "forceReload": True}
    group = rpc(proc, "skills/list", query, 2)["data"][0]
    actual = {s["path"] for s in group["skills"] if s["name"] == NAME and s["enabled"]}
    if group["errors"] or actual != set(paths.values()):
        raise RuntimeError(f"测试技能清单与预期不符。请检查配置和目录。{group['errors']}")


def run_turn(proc, src, inputs, index, observed):
    params = {"cwd": str(src), "ephemeral": True, "approvalPolicy": "never",
              "sandbox": "read-only"}
    thread_id = rpc(proc, "thread/start", params, index)["thread"]["id"]
    result = rpc(proc, "turn/start", {"threadId": thread_id, "input": inputs}, index + 1)
    for reply in messages(proc):
        if reply.get("method") != "turn/completed":
            continue
        turn = reply["params"]["turn"]
        if turn["id"] != result["turn"]["id"] or turn["status"] != "completed":
            raise RuntimeError(f"本轮调用未正确完成。{turn.get('error')}")
        if observed.qsize() != 1:
            raise RuntimeError("预期每轮恰好收到一个模型请求。")
        return observed.get_nowait()


def compare(proc, src, layout, paths, observed):
    verify_catalog(proc, src, paths)
    failures = 0
    for i, (label, prompt, selected, expected) in enumerate(cases(layout, paths)):
        inputs = [{"type": "text", "text": prompt}] + [
            {"type": "skill", "name": NAME, "path": paths[key]} for key in selected
        ]
        actual = run_turn(proc, src, inputs, 3 + 2 * i, observed)
        status = "PASS" if actual == expected else "DIFF"
        print(",".join(layout), label, ",".join(expected) or "-", ",".join(actual) or "-",
              status, sep="\t", flush=True)
        failures += int(actual != expected)
    return failures


def check_layout(server, layout):
    with tempfile.TemporaryDirectory() as tmp:
        src, paths, env = prepare(Path(tmp).resolve(), layout, server.server_port)
        with subprocess.Popen(["codex", "app-server"], cwd=src, env=env, text=True,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
            timer = threading.Timer(45, proc.kill)
            timer.start()
            try:
                return compare(proc, src, layout, paths, server.observed)
            finally:
                timer.cancel()
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()


def main():
    subprocess.run(["codex", "--version"], check=True, timeout=10)
    print("locations", "input", "expected", "observed", "result", sep="\t")
    with ThreadingHTTPServer(("127.0.0.1", 0), Receiver) as server:
        server.observed = queue.Queue()
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            failures = sum(check_layout(server, layout) for layout in LAYOUTS)
        finally:
            server.shutdown()
    if failures:
        raise SystemExit(f"{failures} 组结果与 0.172.0 基准不同。")


if __name__ == "__main__":
    main()
