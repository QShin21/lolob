"""Build 2.5.0 from the 2.4.0 manual. Installation, live HUD, player pictures, style packs and updates change in place."""
from base64 import b64encode
from pathlib import Path
import re
import runpy

ROOT = Path(__file__).resolve().parents[1]
html = runpy.run_path(str(ROOT / "scripts/build-user-manual-240.py"))["html"]
ASSETS = ROOT / "docs/user-manual-2.5.0/images"
OUT = ROOT / "verification-output/user-manual-2.5.0"
OUT.mkdir(exist_ok=True, parents=True)


def replace(old, new, count=None):
    global html
    assert old in html, old
    assert count is None or html.count(old) == count, (old, html.count(old))
    html = html.replace(old, new)


def picture(file, caption, style=""):
    uri = "data:image/png;base64," + b64encode((ASSETS / file).read_bytes()).decode()
    return (f'<figure class="{style}"><a href="#" onclick="showImage(this.querySelector(\'img\'));return false" '
            f'title="点击查看原图"><img src="{uri}" alt="{caption}"></a><figcaption>{caption}</figcaption></figure>')


def swap_picture(caption, file, new_caption=None):
    global html
    assert html.count(f"<figcaption>{caption}</figcaption>") == 1, caption
    target = html.index(f"<figcaption>{caption}</figcaption>")
    start = html.rindex("<figure ", 0, target)
    end = html.index("</figure>", target) + len("</figure>")
    style = re.match(r'<figure class="([^"]*)"', html[start:])[1]
    html = html[:start] + picture(file, new_caption or caption, style) + html[end:]


for mark in ["观澜 2.4.0 用户使用手册", "观澜 2.4.0　 /　", "v2.4.0", "RiftCast-2.4.0-Setup", "GuanLan-2.4.0-Windows", "GuanLan-2.4.0-Relay",
             "<b>2.4.0</b>", "本版对应观澜 2.4.0", "双方使用 2.4.0", "2.4.0 采用主控端直连通道"]:
    replace(mark, mark.replace("2.4.0", "2.5.0"))

# Cover and provenance.
swap_picture("观澜 2.4.0 导播工作台", "studio.png", "观澜 2.5.0 导播工作台")
replace("2.4.0 简化了开播流程，新增“下一步”提示、快速开赛和自动导播。第一次使用从",
        "2.5.0 更换了局内画面和默认风格，新增四套风格包，选手画面栏默认关闭，更新改为优先从清华云盘下载，见<a href=\"#p17\">第 17–19 页</a>和<a href=\"#p39\">第 39 页</a>。第一次使用从", 1)
replace("图 01、15–17、19、20、26、29、30、34–37、第 30 页和封面取自 2.4.0 隔离环境，",
        "图 01、10–12、20、27、29 和封面取自 2.5.0 隔离环境，使用模拟数据；图 15–17、19、26、30、34–37 和第 30 页取自 2.4.0 隔离环境，", 1)
replace("图 02 和 10 取自 2.1.2", "图 02 取自 2.1.2", 1)
replace("历史节目示例沿用 1.0.2，更新弹窗沿用 1.6.0 手册截图。", "历史节目示例沿用 1.0.2，画面样式以实际风格为准。", 1)

# Installation and updates.
replace("双击安装，随后从桌面或开始菜单打开“观澜导播”。",
        "双击安装，随后从桌面或开始菜单打开“观澜导播”。GitHub 较慢时，可从<a href=\"https://cloud.tsinghua.edu.cn/d/52d35641917d48128bd7/\">清华云盘</a>的 v2.5.0 文件夹下载同一文件。", 1)
replace("可从顶部“检查更新”获取后续正式版本。", "可从顶部“检查更新”获取后续正式版本。2.4.2 及更早版本仍从 GitHub 下载，升级到 2.5.0 后优先使用清华云盘。", 1)
replace("升级后检查版本、赛事资料、素材、历史记录和选定风格。",
        "升级后检查版本、赛事资料、素材、历史记录和选定风格。此前使用选手画面的，按<a href=\"#p17\">第 17 页</a>重新打开“显示选手画面栏”。", 1)
swap_picture("图 27　桌面客户端更新弹窗（1.6.0 手册截图，显示曾用名称）", "update.png", "图 27　从清华云盘下载更新　版本号与进度为示例")
replace("软件查询 GitHub 正式 Release；已有最新版本时显示当前版本信息。",
        "软件查询 GitHub 正式 Release，安装包优先从清华云盘下载，云盘不可用时自动改用 GitHub；已有最新版本时显示当前版本信息。", 1)
replace("有新版时等待下载和完整性校验，可在下载期间取消。若网络失败，检查连接后重试。",
        "有新版时等待下载和完整性校验，可在下载期间取消。两个来源的文件都与 GitHub 公布的大小和 SHA-256 核对，一致才会安装。若网络失败，检查连接后重试。", 1)

# Live HUD and player pictures.
swap_picture("图 01　导播台全貌　隔离演示环境，OBS 尚未连接", "studio.png")
swap_picture("图 10　16∶10 观战画面适配示例　右下角为模拟小地图区域", "live.png", "图 10　局内计分板　默认风格巅峰，选手画面栏关闭，背景代替游戏画面")
swap_picture("图 11　十人经济排行示例　累计金币统一降序", "gold-ranking.png")
replace("导播台“选手”任务可手动选择五组对位或按 5 秒轮播；照片和摄像头先配置来源，在实际 PVW 核对。",
        "两侧选手画面默认关闭。需要时在导播台“选手”任务打开“显示选手画面栏”，先配置照片或摄像头，再手动选择对位或按 5 秒轮播；在 PVW 核对后切入。关闭后计分板使用两侧空出的位置，已有素材保留。", 1)
replace("内置 OBS 按游戏画面比例调整选手框和左下角版本号。", "左下角信息牌遮住游戏里的导播控制内容。内置 OBS 按游戏画面比例调整选手框和信息牌。", 1)

# Style packs.
swap_picture("图 12　选中风格后预览效果，可在右下角准备到预监", "style-manager.png", "图 12　选中“赤锋”后预览局内计分板，可在右下角准备到预监")
replace("六套内置风格包括冰川极光、曜金典藏、霓虹脉冲、朱砂墨韵、瓷白竞速和青花瓷 · 云山雅韵，默认使用青花瓷。选择风格后",
        "十套内置风格包括巅峰、赤锋、极夜、曜石、冰川极光、曜金典藏、霓虹脉冲、朱砂墨韵、瓷白竞速和青花瓷 · 云山雅韵。新安装默认使用巅峰，升级后保留已选风格。选择风格后", 1)
replace("<td>默认青花瓷</td>", "<td>默认巅峰</td>", 1)
swap_picture("图 20　节目包装与节目身份设置", "graphics.png")
swap_picture("图 29　节目包装工作面", "graphics.png")

# The preview rests while nobody watches it.
replace("看来源标签；周期快照默认 1 FPS。", "看来源标签；周期快照默认 1 FPS。离开导播台 30 秒后预监休眠，回到导播台约 1 秒恢复。", 1)

assert [int(i) for i in re.findall('data-page="([0-9]+)"', html)] == list(range(1, 60))
file = OUT / "观澜-2.5.0-用户使用手册.html"
file.write_text(html, encoding="utf-8")
print(file)
