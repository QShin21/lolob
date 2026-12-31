"""Build 2.6.0 from the 2.5.0 manual. The live HUD, style packs and upgrade notes change in place."""
from base64 import b64encode
from pathlib import Path
import re
import runpy

ROOT = Path(__file__).resolve().parents[1]
html = runpy.run_path(str(ROOT / "scripts/build-user-manual-250.py"))["html"]
ASSETS = ROOT / "docs/user-manual-2.6.0/images"
OUT = ROOT / "verification-output/user-manual-2.6.0"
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


for mark in ["观澜 2.5.0 用户使用手册", "观澜 2.5.0　 /　", "v2.5.0", "RiftCast-2.5.0-Setup", "GuanLan-2.5.0-Windows", "GuanLan-2.5.0-Relay",
             "<b>2.5.0</b>", "本版对应观澜 2.5.0", "双方使用 2.5.0", "2.5.0 采用主控端直连通道"]:
    replace(mark, mark.replace("2.5.0", "2.6.0"))

# Cover and provenance.
swap_picture("观澜 2.5.0 导播工作台", "studio.png", "观澜 2.6.0 导播工作台")
replace("2.5.0 更换了局内画面和默认风格，新增四套风格包，选手画面栏默认关闭，更新改为优先从清华云盘下载，见<a href=\"#p17\">第 17–19 页</a>和<a href=\"#p39\">第 39 页</a>。第一次使用从",
        "2.6.0 换成十套职业赛事风格，旧的内置风格已移除，经济差箭头改为指向经济较低的一方，见<a href=\"#p17\">第 17–19 页</a>。第一次使用从", 1)
replace("图 01、10–12、20、27、29 和封面取自 2.5.0 隔离环境，使用模拟数据；",
        "图 01、10–12 和封面取自 2.6.0 隔离环境，图 20、27、29 取自 2.5.0 隔离环境，使用模拟数据；", 1)

# Upgrade.
replace("升级后检查版本、赛事资料、素材、历史记录和选定风格。",
        "升级后检查版本、赛事资料、素材、历史记录和选定风格。此前使用旧内置风格的，会自动换成默认风格，按<a href=\"#p18\">第 18 页</a>重新选择。", 1)

# Live HUD.
swap_picture("图 01　导播台全貌　隔离演示环境，OBS 尚未连接", "studio.png")
swap_picture("图 10　局内计分板　默认风格巅峰，选手画面栏关闭，背景代替游戏画面", "live.png", "图 10　局内计分板　默认风格 LPL 2026，选手画面栏关闭，背景代替游戏画面")
swap_picture("图 11　十人经济排行示例　累计金币统一降序", "gold-ranking.png")
replace("底部五组对位检查选手、英雄、KDA、补刀和金币来源。",
        "底部五组对位检查选手、英雄、KDA、补刀和金币来源。经济差箭头的尖端指向经济较低的一方，颜色为领先方。", 1)

# Style packs.
swap_picture("图 12　选中“赤锋”后预览局内计分板，可在右下角准备到预监", "style-manager.png", "图 12　选中“LCK 2026 风格”后预览局内计分板，可在右下角准备到预监")
replace("十套内置风格包括巅峰、赤锋、极夜、曜石、冰川极光、曜金典藏、霓虹脉冲、朱砂墨韵、瓷白竞速和青花瓷 · 云山雅韵。新安装默认使用巅峰，升级后保留已选风格。选择风格后",
        "十套内置风格依据职业赛事公开转播画面绘制：LPL 2026（默认）、全球总决赛 2026 与 2024、MSI 2025、全球先锋赛 2026、LCK 2026、KeSPA 杯 2026、EWC 2025、LEC 2026、LCS 2026。旧内置风格已移除，导入或自己保存的风格保留。选择风格后", 1)
replace("<td>默认巅峰</td>", "<td>默认 LPL 2026</td>", 1)

assert [int(i) for i in re.findall('data-page="([0-9]+)"', html)] == list(range(1, 60))
file = OUT / "观澜-2.6.0-用户使用手册.html"
file.write_text(html, encoding="utf-8")
print(file)
