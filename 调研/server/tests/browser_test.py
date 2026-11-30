"""Exercise the Web UI against the real local HTTP server and a deterministic adapter."""
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest

from playwright.sync_api import expect, sync_playwright


FIXTURE = """
import { createServer } from './server/http.js'
const adapter = {
  label: 'DeepSeek', available: true,
  async run({ prompt, onDelta, signal }) {
    if (prompt === '等待测试') {
      onDelta('部分回复')
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
      return {}
    }
    onDelta('**流式回答**\\n\\n搜索关键词\\n\\n<a href="javascript:alert(1)">恶意链接</a>')
    return {}
  },
}
const server = createServer({ directory: process.argv[1], providers: {
  codex: { label: 'Codex App Server', available: false },
  claude: { label: 'Claude Agent SDK', available: false, configuration: '设置 ANTHROPIC_API_KEY 后重启服务' },
  deepseek: adapter,
} })
server.listen(0, '127.0.0.1', () => console.log('http://127.0.0.1:' + server.address().port))
"""


class ChatBrowserTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        root = Path(__file__).resolve().parents[2]
        directory = TemporaryDirectory()
        cls.addClassCleanup(directory.cleanup)
        process = subprocess.Popen(
            ["node", "--input-type=module", "-e", FIXTURE, directory.name],
            cwd=root, stdout=subprocess.PIPE, text=True,
        )
        cls.addClassCleanup(cls.stop_process, process)
        cls.url = process.stdout.readline().strip()
        assert cls.url.startswith("http://127.0.0.1:"), cls.url
        playwright = sync_playwright().start()
        cls.addClassCleanup(playwright.stop)
        options = {"channel": os.environ["PLAYWRIGHT_CHANNEL"]} if os.environ.get("PLAYWRIGHT_CHANNEL") else {}
        cls.browser = playwright.chromium.launch(**options)
        cls.addClassCleanup(cls.browser.close)

    @staticmethod
    def stop_process(process):
        process.terminate()
        process.wait(timeout=5)
        process.stdout.close()

    def test_desktop_chat_lifecycle(self):
        page = self.browser.new_page(viewport={"width": 1440, "height": 900})
        self.addCleanup(page.close)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(self.url)
        provider = page.get_by_label("选择对话后端")
        expect(provider).to_have_value("deepseek")
        provider.select_option("claude")
        expect(page.get_by_role("status").filter(has_text="ANTHROPIC_API_KEY")).to_be_visible()
        provider.select_option("deepseek")
        page.get_by_role("button", name="梳理需求").click()
        draft = page.get_by_role("textbox", name="消息")
        expect(draft).to_have_value("帮我把下面的需求整理成可以执行的任务清单。先问我需要补充哪些信息。")
        draft.fill("测试聊天")
        draft.press("Enter")
        expect(page.locator(".markdown strong")).to_have_text("流式回答")
        expect(page.get_by_text("恶意链接")).not_to_have_attribute("href", "javascript:alert(1)")
        expect(provider).to_be_disabled()
        page.reload()
        expect(page.get_by_text("测试聊天", exact=True).last).to_be_visible()
        draft.fill("等待测试")
        page.get_by_role("button", name="发送消息").click()
        expect(page.get_by_text("部分回复", exact=True)).to_be_visible()
        page.get_by_role("button", name="停止生成").click()
        expect(page.get_by_text("已停止生成")).to_be_visible()
        page.get_by_role("button", name="新对话").click()
        expect(page.get_by_role("heading", name="有什么可以帮你？")).to_be_visible()
        page.get_by_role("button", name="搜索对话").click()
        page.get_by_role("searchbox").fill("搜索关键词")
        page.get_by_role("dialog").get_by_role("button", name="测试聊天").click()
        expect(page.get_by_text("已停止生成")).to_be_visible()
        page.get_by_label("对话选项").click()
        page.get_by_role("button", name="重命名").click()
        page.get_by_role("textbox", name="对话名称").fill("已改名")
        page.get_by_role("button", name="保存").click()
        expect(page.locator("#current-title")).to_have_text("已改名")
        page.get_by_label("对话选项").click()
        page.get_by_role("button", name="删除对话").click()
        page.get_by_role("dialog").get_by_role("button", name="删除", exact=True).click()
        expect(page.get_by_role("heading", name="有什么可以帮你？")).to_be_visible()
        self.assertFalse(errors)

    def test_mobile_sidebar_and_composer(self):
        page = self.browser.new_page(viewport={"width": 375, "height": 812}, is_mobile=True, has_touch=True)
        self.addCleanup(page.close)
        page.goto(self.url)
        sidebar = page.get_by_role("complementary", name="对话侧边栏")
        expect(sidebar).not_to_be_visible()
        page.get_by_role("button", name="打开侧边栏").click()
        expect(sidebar).to_be_visible()
        page.get_by_role("button", name="新对话").click()
        expect(sidebar).not_to_be_visible()
        page.get_by_role("textbox", name="消息").fill("移动端测试")
        page.get_by_role("button", name="发送消息").click()
        expect(page.locator(".markdown strong")).to_have_text("流式回答")
        self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))


if __name__ == "__main__":
    unittest.main()
