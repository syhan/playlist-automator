#!/usr/bin/env python3
"""通过 WiFi adb 操作红米 K30 上的网易云 App：
  1. 清理共享歌单的协作者（默认保留：大藏藏、吼吼破喉咙）
  2. 点「邀请好友 → 复制链接」，从剪贴板取出当天的新邀请链接
运行结束把屏幕熄掉。

stdout 只输出一行邀请链接；过程日志全部写到 stderr。
环境变量：
  ADB               adb 路径（默认 ~/.local/bin/adb）
  PHONE_SERIAL      默认 10.0.0.168:5555
  PHONE_PLAYLIST_ID 默认 6876152675
  PHONE_KEEP_NAMES  逗号分隔的保留昵称，默认 大藏藏,吼吼破喉咙
"""

import html
import os
import re
import subprocess
import sys
import time

ADB = os.path.expanduser(os.environ.get("ADB", "~/.local/bin/adb"))
SERIAL = os.environ.get("PHONE_SERIAL", "10.0.0.168:5555")
PLAYLIST_ID = os.environ.get("PHONE_PLAYLIST_ID", "6876152675")
KEEP_NAMES = {
    s.strip()
    for s in os.environ.get("PHONE_KEEP_NAMES", "大藏藏,吼吼破喉咙").split(",")
    if s.strip()
}
PACKAGE = "com.netease.cloudmusic"
UI_XML = "/sdcard/automator_ui.xml"


def log(*args):
    print("[phone]", *args, file=sys.stderr, flush=True)


def adb(*args, timeout=25, check=True):
    p = subprocess.run(
        [ADB, "-s", SERIAL, *args], capture_output=True, text=True, timeout=timeout
    )
    if check and p.returncode != 0:
        detail = (p.stderr or p.stdout or "").strip().replace("\n", " ")[:200]
        raise RuntimeError(f"adb {' '.join(args[:3])} 失败(rc={p.returncode}): {detail}")
    return (p.stdout or "").strip()


def ensure_device():
    out = adb("devices", check=False)
    if SERIAL not in out or f"{SERIAL}\tdevice" not in out:
        r = adb("connect", SERIAL, check=False)
        if "connected" not in r:
            raise RuntimeError(f"adb connect {SERIAL} 失败: {r}")
        time.sleep(1)
        out = adb("devices", check=False)
        if f"{SERIAL}\tdevice" not in out:
            raise RuntimeError(f"手机离线或未授权: {out}")


class Node:
    __slots__ = ("text", "desc", "rid", "cls", "x0", "y0", "x1", "y1")

    def __init__(self, el):
        self.text = html.unescape(el.get("text") or "").strip()
        self.desc = html.unescape(el.get("content-desc") or "").strip()
        self.rid = el.get("resource-id") or ""
        self.cls = el.get("class") or ""
        m = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", el.get("bounds") or "")
        if m:
            self.x0, self.y0, self.x1, self.y1 = map(int, m.groups())
        else:
            self.x0 = self.y0 = self.x1 = self.y1 = 0

    @property
    def cx(self):
        return (self.x0 + self.x1) // 2

    @property
    def cy(self):
        return (self.y0 + self.y1) // 2

    @property
    def visible(self):
        return self.x1 > self.x0 and self.y1 > self.y0


def ui_dump():
    last = ""
    for _ in range(4):
        p = subprocess.run(
            [ADB, "-s", SERIAL, "shell", "uiautomator", "dump", UI_XML],
            capture_output=True,
            text=True,
            timeout=25,
        )
        last = (p.stdout or "") + (p.stderr or "")
        xml = adb("shell", "cat", UI_XML, timeout=20, check=False)
        if "<hierarchy" in xml:
            nodes = parse_nodes(xml)
            if nodes:
                return nodes
            last = "XML 里没有 node"
        time.sleep(0.7)
    raise RuntimeError(f"uiautomator dump 失败: {last.strip()[:160]}")


ATTR_RE = re.compile(r'([\w:-]+)="([^"]*)"')


class AttrNode:
    def __init__(self, attrs):
        self.attrs = attrs

    def get(self, key):
        return self.attrs.get(key)


def parse_nodes(xml):
    """轻量解析 uiautomator dump（只取 <node ...> 的属性，不引入 XML 解析器）。"""
    nodes = []
    for m in re.finditer(r"<node\b([^>]*)>", xml):
        attrs = dict(ATTR_RE.findall(m.group(1)))
        nodes.append(Node(AttrNode(attrs)))
    return nodes


def tap(node):
    if not node.visible:
        raise RuntimeError("尝试点击不可见节点")
    adb("shell", "input", "tap", str(node.cx), str(node.cy))


def tap_xy(x, y):
    adb("shell", "input", "tap", str(int(x)), str(int(y)))


def screen_awake():
    out = adb("shell", "dumpsys", "power", timeout=20)
    m = re.search(r"mWakefulness=(\w+)", out)
    return bool(m and m.group(1) == "Awake")


def wake_screen():
    if not screen_awake():
        log("点亮屏幕")
        adb("shell", "input", "keyevent", "KEYCODE_WAKEUP")
        for _ in range(6):
            time.sleep(0.6)
            if screen_awake():
                break
    adb("shell", "wm", "dismiss-keyguard", check=False)
    time.sleep(0.5)


def sleep_screen():
    try:
        adb("shell", "input", "keyevent", "KEYCODE_SLEEP", check=False)
        for _ in range(4):
            time.sleep(0.5)
            if not screen_awake():
                return
    except Exception as err:  # noqa: BLE001
        log("熄屏失败:", err)


def open_playlist():
    log("打开歌单", PLAYLIST_ID)
    adb(
        "shell",
        "am",
        "start",
        "-a",
        "android.intent.action.VIEW",
        "-d",
        f"orpheus://playlist/{PLAYLIST_ID}",
    )
    for _ in range(12):
        time.sleep(1.2)
        nodes = ui_dump()
        hits = [n for n in nodes if re.search(r"等\d+人$", n.text)]
        if hits:
            return hits[0]
        if any("FM刘群" in n.text or "FM" in n.text for n in nodes) and any(
            "播放全部" in n.text or "添加歌曲" in n.text for n in nodes
        ):
            # 页面加载了但没有“等N人”节点（可能成员只剩创建者？）
            raise RuntimeError("歌单页已打开但找不到‘等N人’入口")
    raise RuntimeError("打开桃歌单页超时")


def open_shared_sheet(entry):
    log("打开共享者面板:", entry.text)
    tap(entry)
    for _ in range(8):
        time.sleep(1.0)
        nodes = ui_dump()
        if any(n.text == "共享者" for n in nodes):
            return nodes
    raise RuntimeError("共享者面板没有弹出")


def removal_targets(nodes):
    """返回 [(移除按钮 Node, 成员昵称)]，只挑有对应昵称的移除按钮。"""
    if any("确认要将" in n.text for n in nodes):
        return []
    removes = [n for n in nodes if n.text == "移除" and n.visible]
    names = [
        n
        for n in nodes
        if n.visible
        and n.text
        and n.text
        not in {"移除", "取消", "共享者", "创建者", "邀请好友", "暂无贡献歌曲"}
        and "确认要将" not in n.text
        and n.x0 < 700
    ]
    out = []
    for r in removes:
        cands = []
        for n in names:
            if (n.y0 <= r.cy <= n.y1 or abs(n.cy - r.cy) <= 70) and n.x0 < r.x0:
                cands.append((abs(n.cy - r.cy), n))
        if cands:
            cands.sort(key=lambda x: x[0])
            out.append((r, cands[0][1].text))
    return out


def confirm_dialog():
    """在确认弹框里点“移除”。返回 True 表示已点。"""
    for _ in range(8):
        time.sleep(0.7)
        nodes = ui_dump()
        if not any("确认要将" in n.text for n in nodes):
            continue
        btns = [
            n
            for n in nodes
            if n.text == "移除"
            and n.cls.endswith("Button")
            and n.rid.endswith(":id/button1")
        ] or [n for n in nodes if n.text == "移除" and n.cls.endswith("Button")]
        if btns:
            tap(btns[-1])
            return True
    return False


def clean_members(sheet_nodes):
    removed = []
    for _ in range(30):
        targets = removal_targets(sheet_nodes)
        if not targets:
            return len(removed)
        extra = [(r, name) for r, name in targets if name not in KEEP_NAMES]
        if not extra:
            return len(removed)
        r, name = extra[0]
        log("移除协作者:", name)
        tap(r)
        if not confirm_dialog():
            # 可能直接移除了（没有弹框），继续下一轮看列表
            log("没有看到确认弹框，重新读取列表")
        time.sleep(1.5)
        sheet_nodes = ui_dump()
        if not any(n.text == "共享者" for n in sheet_nodes):
            raise RuntimeError("移除后共享者面板消失了")
        removed.append(name)
    raise RuntimeError("移除协作者次数过多（>30），停止")


def open_invite_sheet(sheet_nodes):
    inv = [n for n in sheet_nodes if n.text == "邀请好友"]
    if not inv:
        raise RuntimeError("找不到「邀请好友」按钮")
    node = inv[0]
    log("点「邀请好友」")
    # 这个按钮贴在半屏底部，bounds 可能被窗口底边裁掉；按实测点 y=2235 附近
    tap_xy(node.cx, min(node.cy, 2235))
    for _ in range(6):
        time.sleep(1.0)
        nodes = ui_dump()
        copy_nodes = [n for n in nodes if n.text == "复制链接"]
        if copy_nodes:
            log("点「复制链接」")
            tap(copy_nodes[0])
            time.sleep(1.2)
            return
    raise RuntimeError("分享面板里找不到「复制链接」")


def read_clipboard():
    """Android 12 没有 cmd clipboard：在系统设置搜索框里粘贴再读出来。"""
    adb("shell", "am", "force-stop", "com.android.settings", check=False)
    adb("shell", "am", "start", "-a", "android.settings.SETTINGS")
    entry = None
    for _ in range(6):
        time.sleep(1.2)
        nodes = ui_dump()
        boxes = [
            n
            for n in nodes
            if n.visible
            and (
                n.rid.endswith(":id/input")
                or "搜索系统设置项" in n.text
                or n.desc == "搜索"
            )
        ]
        if boxes:
            entry = boxes[0]
            break
    if not entry:
        raise RuntimeError("设置页找不到搜索框")
    tap(entry)
    time.sleep(1.0)
    adb("shell", "input", "keyevent", "279")  # KEYCODE_PASTE
    time.sleep(1.0)
    nodes = ui_dump()
    for n in nodes:
        if "https://y.music.163.com/m/playlist" in n.text or "sharedId=" in n.text:
            m = re.search(
                r"https://y\.music\.163\.com/m/playlist\?[^\s，\"'<>]+", n.text
            )
            if m:
                return m.group(0)
    raise RuntimeError("剪贴板里没读到邀请链接（可能「复制链接」失败）")


def main():
    ensure_device()
    wake_screen()
    link = None
    try:
        entry = open_playlist()
        sheet = open_shared_sheet(entry)
        removed = clean_members(sheet)
        log("本轮移除协作者数:", removed)
        sheet = ui_dump()
        if not any(n.text == "共享者" for n in sheet):
            # 拿最新状态再找一次入口
            nodes = ui_dump()
            hits = [n for n in nodes if re.search(r"等\d+人$", n.text)]
            if hits:
                sheet = open_shared_sheet(hits[0])
        open_invite_sheet(sheet)
        link = read_clipboard()
        if not re.search(r"[?&]sharedId=[0-9A-Za-z]+", link):
            raise RuntimeError(f"读到的链接没有 sharedId: {link[:80]}")
        log("已生成新邀请链接，长度", len(link))
    finally:
        adb("shell", "am", "force-stop", "com.android.settings", check=False)
        adb("shell", "input", "keyevent", "KEYCODE_HOME", check=False)
        sleep_screen()
    print(link, flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # noqa: BLE001
        log("失败:", e)
        sys.exit(1)
