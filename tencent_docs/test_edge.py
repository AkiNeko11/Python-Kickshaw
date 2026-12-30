"""用独立的临时 Edge 配置和本地测试页验证下载，不连接用户的 Edge 会话。"""

import json
import os
import shutil
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote, unquote


EDGE = Path(os.environ.get("ProgramFiles(x86)", "C:/Program Files (x86)")) / "Microsoft/Edge/Application/msedge.exe"
PAGE = """<!doctype html><meta charset="UTF-8">
<button onclick="bad()">下载</button><button onclick="bad()">批量下载</button>
<table>
  <tr><td><input type="checkbox" checked></td><td title="测试 表.csv">测试…</td></tr>
  <tr><td><input type="checkbox"></td><td>未勾选.csv</td></tr>
  <tr><td><input type="checkbox" checked></td><td><span class="file-item-name">second.CSV</span></td>
      <td><button title="更多">…</button></td></tr>
  <tr><td><input type="checkbox"></td><td>other.xlsx</td></tr>
</table>
<script>
const bad = () => fetch('/unexpected');
if (location.search === '?mixed') document.querySelector('tr:last-child input').checked = true;
if (location.search === '?manual') document.querySelectorAll('input').forEach(el => el.checked = false);
for (const row of document.querySelectorAll('tr')) {
  const name = row.cells[1].title || row.cells[1].textContent;
  function menu(e) {
    e.preventDefault();
    if (document.querySelectorAll('input:checked').length > 1) return bad();
    const bar = document.createElement("button");
    bar.id = "DownloadMenuItem";
    bar.className = "menu-button";
    bar.textContent = "下载";
    bar.onclick = bad;
    document.body.append(bar);
    const button = document.createElement("button");
    button.id = "DownloadMenuItem";
    button.setAttribute("role", "menuitem");
    button.innerHTML = "<span>下载</span>";
    if (location.search === '?blocked') button.disabled = true;
    button.onclick = () => {
      bar.remove();
      button.remove();
      const link = document.createElement("a");
      link.href = "/files/" + encodeURIComponent(name);
      link.download = name;
      link.click();
    };
    document.body.append(button);
  }
  if (row.querySelector("button")) row.querySelector("button").onclick = menu;
  else row.oncontextmenu = menu;
}
</script>"""

VIRTUAL = """<!doctype html><meta charset="UTF-8">
<div id="view" style="height:160px;overflow:auto"><div id="list" style="height:400px;position:relative"></div></div>
<script>
const view = document.querySelector("#view"), list = document.querySelector("#list");
function render() {
  list.replaceChildren();
  const first = Math.floor(view.scrollTop / 40);
  for (let i = first; i < Math.min(first + 5, 10); i++) {
    const name = "row" + i + ".csv";
    const row = document.createElement("div");
    row.setAttribute("role","listitem");
    row.style.cssText = "position:absolute;height:40px;top:" + i*40 + "px";
    row.innerHTML = '<a href="/document/' + i + '">' + name + '</a>';
    row.oncontextmenu = e => {
      e.preventDefault();
      const a = document.createElement("a");
      a.href = "/files/" + name;
      a.download = name;
      a.textContent = "下载";
      a.onclick = () => setTimeout(() => a.remove(), 0);
      document.body.append(a);
    };
    list.append(row);
  }
}
view.onscroll = render;
view.scrollTop = 120;
render();
</script>"""

REPORT = """
if (location.pathname.includes("/folder/")) {
  document.getElementById("tencent-docs-csv-queue").shadowRoot.querySelector("button.primary").click();
}
if (location.search === "?manual") {
  const panel = document.getElementById("tencent-docs-csv-queue").shadowRoot;
  panel.querySelectorAll("input")[1].click();
  panel.querySelector("button.primary").click();
}
const timer = setInterval(() => {
  const host = document.getElementById("tencent-docs-csv-queue");
  if (!host || host.dataset.running) return;
  clearInterval(timer);
  const panel = host.shadowRoot;
  const cases = ["", "?mixed", "?blocked", "?manual", "?folder", "?resume", "?large"];
  const next = cases[cases.indexOf(location.search) + 1];
  fetch("/report" + location.search, {method:"POST", body: panel.querySelector("strong").textContent +
    " " + panel.querySelector("p").textContent}).then(() => {
      if (next === "?folder") location.href = "/folder/demo?folder";
      else if (next === "?large") location.href = "/folder/large?large";
      else if (next) location.search = next;
    });
}, 200);
"""


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        if self.path.startswith("/files/"):
            name = unquote(self.path[7:])
            self.server.files.append(name)
            self.send_header("Content-Type", "text/csv")
            self.send_header("Content-Disposition", "attachment; filename*=UTF-8''" + quote(name))
            data = b"key,value\n1,2\n"
        elif self.path == "/folder/large?large":
            self.send_header("Content-Type", "text/html; charset=utf-8")
            data = (VIRTUAL.replace("160px", "640px").replace("400px", "160000px")
                    .replace("first + 5, 10", "first + 16, 4000")).encode()
        elif self.path.startswith("/folder/"):
            self.send_header("Content-Type", "text/html; charset=utf-8")
            data = VIRTUAL.encode()
        elif self.path.split("?")[0] == "/":
            self.send_header("Content-Type", "text/html; charset=utf-8")
            data = PAGE.encode()
        else:
            if self.path == "/unexpected":
                self.server.files.append("unexpected")
            data = b""
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        self.server.reports.append(self.rfile.read(int(self.headers["Content-Length"])).decode())
        self.send_response(204)
        self.end_headers()
        if self.path == "/report?large":
            self.server.done.set()


def test_edge():
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp, \
            ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        server.files, server.reports, server.done = [], [], threading.Event()
        url = f"http://127.0.0.1:{server.server_port}"
        root = Path(tmp)
        profile = root / "profile"
        folder = root / "downloads" / "腾讯文档CSV"
        folder.mkdir(parents=True)
        original = folder / "测试 表.csv"
        original.write_text("original", encoding="utf-8")
        (profile / "Default").mkdir(parents=True)
        # 无界面测试无法点击浏览器提示，仅临时测试配置中的本机样例站点允许连续下载。
        prefs = {
            "download": {"default_directory": str(folder.parent)},
            "profile": {"content_settings": {"exceptions": {
                "automatic_downloads": {url + ",*": {"setting": 1}}
            }}},
        }
        (profile / "Default/Preferences").write_text(json.dumps(prefs), encoding="utf-8")

        # 只修改测试副本。自动注入与点击工具栏按钮使用同一个 list.js。
        ext = root / "extension"
        shutil.copytree(Path(__file__).with_name("extension"), ext)
        manifest = ext / "manifest.json"
        config = json.loads(manifest.read_text(encoding="utf-8"))
        config["content_scripts"] = [{"matches": ["http://127.0.0.1/*"], "js": ["list.js", "report.js"]}]
        manifest.write_text(json.dumps(config), encoding="utf-8")
        (ext / "report.js").write_text(REPORT, encoding="utf-8")
        # 4000 行测试只检查交给下载器的文件名与顺序，实际落盘由上面的短队列覆盖。
        script = ext / "list.js"
        script.write_text(script.read_text(encoding="utf-8").replace(
            "await download(name, item.key);",
            """if (location.search === "?large") {
              if (name !== "row" + completed + ".csv") throw new Error("文件顺序不符 " + name);
            } else await download(name, item.key);"""
        ).replace("await wait(180);", "await wait(location.search === '?large' ? 40 : 180);"),
            encoding="utf-8")
        worker = ext / "background.js"
        code = worker.read_text(encoding="utf-8").replace(
            "function isDocs(url) {", 'function isDocs(url) { if (url?.startsWith("' + url + '/")) return true;'
        )
        worker.write_text(code, encoding="utf-8")
        threading.Thread(target=server.serve_forever, daemon=True).start()
        with subprocess.Popen([
            str(EDGE), "--headless", "--no-first-run", "--no-default-browser-check",
            "--disable-background-networking", "--disable-sync",
            f"--user-data-dir={profile}", f"--load-extension={ext}", url + "/",
        ], creationflags=subprocess.CREATE_NO_WINDOW) as edge:
            try:
                server.done.wait(90)
                print(*server.reports, sep="\n")
                print(server.files, [str(p.relative_to(root)) for p in folder.parent.rglob("*")])
                success, mixed, blocked, manual, whole, resume, large = server.reports
                assert "保存 4000 份" in large
                assert "保存 10 份" in whole and "跳过 10 份" in resume
                assert success.startswith("下载完成") and manual.startswith("下载完成")
                assert "选中数量" in mixed and "下载按钮不可用" in blocked
                assert server.files == ["测试 表.csv", "second.CSV", "未勾选.csv"] + [f"row{i}.csv" for i in range(10)]
                assert list(folder.parent.iterdir()) == [folder]
                assert original.read_text(encoding="utf-8") == "original"
                assert (folder / "测试 表 (1).csv").read_bytes() == b"key,value\n1,2\n"
                assert (folder / "second.CSV").read_bytes() == b"key,value\n1,2\n"
                assert (folder / "未勾选.csv").read_bytes() == b"key,value\n1,2\n"
            finally:
                edge.terminate()
                server.shutdown()


if __name__ == "__main__":
    test_edge()
