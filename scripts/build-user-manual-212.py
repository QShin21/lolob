"""Build 2.1.2 from the same offline manual that shipped with 2.1.1."""
from base64 import b64encode
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / "docs/user-manual-2.1.0/观澜-2.1.0-用户使用手册.html"
ASSETS = ROOT / "docs/user-manual-2.1.2/images"
OUT = ROOT / "verification-output/user-manual-2.1.2"
OUT.mkdir(exist_ok=True, parents=True)
html = BASE.read_text(encoding="utf-8")


def replace(old, new):
    global html
    assert old in html, old
    html = html.replace(old, new)


def picture(file, caption, style=""):
    uri = "data:image/png;base64," + b64encode((ASSETS / file).read_bytes()).decode()
    return (f'<figure class="{style}"><a href="#" onclick="showImage(this.querySelector(\'img\'));return false" '
            f'title="点击查看原图"><img src="{uri}" alt="{caption}"></a><figcaption>{caption}</figcaption></figure>')


def swap_picture(caption, figure):
    global html
    target = html.index(f"<figcaption>{caption}</figcaption>")
    start = html.rindex("<figure ", 0, target)
    end = html.index("</figure>", target) + len("</figure>")
    html = html[:start] + figure + html[end:]


# Keep original attributions and the page about the 2.1.0 redesign.
for mark in ["观澜 2.1.0 用户使用手册", "观澜 2.1.0　 /　", "v2.1.0",
             "RiftCast-2.1.0-Setup", "GuanLan-2.1.0-Windows", "<b>2.1.0</b>",
             "本版对应观澜 2.1.0", "双方使用 2.1.0", "2.1.0 采用主控端直连通道"]:
    replace(mark, mark.replace("2.1.0", "2.1.2"))
replace("本版视觉变化见", "赛事设置、排期与晋级见<a href=\"#p40\">第 40–42 页</a>。工作台布局见")
replace("章节与操作说明沿用 2.0.0 手册。2.1.0 重做了导播工作台界面，操作流程、快捷键与数据格式保持不变。",
        "2.1.2 增加赛事编辑、批量排期与名单维护，调整观战画面的布局。赛事中心操作见<a href=\"#p40\">第 40–42 页</a>。")
replace("工作台截图从 2.1.0 隔离实例重新截取，队伍和对局使用测试资料。",
        "图 02、10 和 28 系列取自 2.1.2 隔离测试，使用示例队伍和模拟场景。其余工作台截图沿用 2.1.0。")
replace("整届赛事的自动排赛和晋级使用“赛事中心”，见<a href=\"#p40\">第 40 页</a>。",
        "整届赛事的排期、对阵和晋级使用“赛事中心”，见<a href=\"#p40\">第 40–42 页</a>。")
swap_picture("图 02　战队与选手资料编辑", picture("team-library-1600.png", "图 02　战队与选手　补齐五路、添加和移除选手"))
replace("按上单、打野、中单、下路、辅助维护五名选手。分别核对播出名、游戏账号及照片，确保资料身份能够与客户端样本匹配。",
        "点击“补齐五路”添加缺少的位置，或用“添加选手”逐人录入首发和替补。每队最多 20 人。填写播出名，核对账号、分路和照片。行末移除按钮只改动草稿。")
replace("检查十人身份和字段来源；缺采或过期时显示缺失标记。",
        "先核对十人身份。受支持的国服观战可读取精确补刀和技能冷却。过期数据会隐藏。")
swap_picture("图 10　局内计分板示例　黑色部分为待合成的视频区域",
             picture("live-1610.png", "图 10　16∶10 观战画面适配示例　右下角为模拟小地图区域", "wide"))
replace("“游戏原生 HUD”中的自动隐藏或 OBS 遮挡需结合当前观战布局检查；OCR 采样要保留需要的原始数字，小地图和原生英雄区域按节目设计保留。",
        "内置 OBS 按游戏画面比例调整选手框和左下角版本号。更换窗口或分辨率后，检查右下角小地图、原生英雄区域和字幕。使用 OCR 时保留采样数字。")
replace("进入本机英雄联盟游戏或回放，选择正确游戏窗口。选择系统声音输出设备，按需启用真实解说麦克风。",
        "进入本机观战或回放。“游戏窗口”选“自动匹配英雄联盟”，也可指定窗口。选择系统声音输出设备，按需启用解说麦克风。")
replace("核对 PGM 合成和实际 PVW，检查小地图、原生 HUD 与 观澜包装边界。默认周期快照每秒 1 帧。",
        "核对 PGM 和实际 PVW。若切入受阻，先检查本局时间与选手，再将导播台阶段切到“局内”。")
replace("国服观战遥测会在支持的游戏构建中补充生命、技能冷却、经济等字段；未知构建等待适配。",
        "国服 16.24.848.5056 的观战进程通过核对后，可补充生命、经济、精确补刀和技能冷却。仅观战时无需开启回放控制。")

# Add two operator pages to the event chapter. All later anchors move with their pages.
replace("39–43", "39–45")
replace("44–47", "46–49")
for old in range(47, 40, -1):
    new = old + 2
    replace(f'id="p{old}" data-page="{old}"', f'id="p{new}" data-page="{new}"')
    html = html.replace(f'href="#p{old}"', f'href="#p{new}"').replace(f"第 {old} 页", f"第 {new} 页")
    replace(f">{old} / 47</span>", f">{new} / 47</span>")
replace(" / 47</span>", " / 49</span>")


def event_page(num, title, lead, image, steps, note, detail):
    items = "".join(f"<li>{line}</li>" for line in steps)
    return (f'<section class="sheet" id="p{num}" data-page="{num}"><div class="kicker">观澜 2.1.2　 /　赛事制作</div>'
            f'<h2>{title}</h2><div class="lead">{lead}</div><div class="content">{image}<ol>{items}</ol>'
            f'<aside class="note"><b>{note}</b><p>{detail}</p></aside></div>'
            f'<footer class="footer"><span>观澜 2.1.2 用户使用手册</span><span>{num} / 49</span></footer></section>')


overview = event_page(40, "建立赛事与维护参赛名单", "入口　赛事 → 赛事中心",
    picture("event-1600.png", "图 28a　赛事目录、设置与对阵进度"), [
        "点击“建立整届赛事”。选择单败、双败、循环赛、小组循环加淘汰或瑞士轮，填写首场时间、间隔和局数。勾选已有战队，也可以每行输入一支新队。",
        "按种子顺序核对首轮和轮空，点击“生成整届赛事”。进入“参赛名单”选择战队，填写选手资料并保存。名单同步到战队库，逐局档案保留当时的资料。",
        "点击“编辑赛事”修改名称或待赛安排。调整开赛时间或间隔时，核对受影响的场数。局数的修改只应用于相应的待赛对阵。",
        "改赛制、队伍或种子会替换本届对阵，先核对预览再确认重新编排。已载入或有赛果时，可用“复制新建”沿用队伍和赛制，单独生成新赛程。"
    ], "整理目录", "主导播可用“收起赛事”隐藏旧赛事，进入“已收起”可恢复显示。资料和档案保留。单场比赛仍可在“独立对阵”中创建。")

batch = event_page(41, "批量调整比赛时间和场地", "入口　赛事中心 → 对阵与晋级 → 批量排期",
    picture("batch-1600.png", "图 28b　首轮四场同时开赛　右侧绿色文字为新安排"), [
        "按比赛日或状态筛选，也可搜索战队、轮次、场地或备注。点击“批量排期”，先确认选中的场数。默认勾选当前筛选下所有可排期的对阵，包含其他分页。",
        "按轮次选择，或“清空选择”后逐场勾选。已载入、已开赛、已有赛果和轮空场次不会列入批量排期。",
        "赛程整体延后 30 分钟，选择“整体提前 / 延后”并填 30。提前 15 分钟则填 -15。要按场次编号排期，选择“指定首场与间隔”。间隔填 0 可多台同时开赛。",
        "可统一局数或场地。仅改场地时选择“保留原时间”。逐行比较原安排和新安排，核对所选场数后点击“应用到 … 场”。"
    ], "赛前复核", "多台同时开赛前，核对队伍和直播台是否冲突。用“统计 CSV”导出赛程、场地和备注。时间字段采用带时区的标准时间，界面按本机时区显示。")

results = event_page(42, "调整单场、补录赛果与晋级", "入口　赛事中心 → 对阵与晋级 → 调整 / 赛果",
    picture("edit-match-1600.png", "图 28c　左侧保存场次安排，右侧填写大场比分和原因"), [
        "可填写场次名称、直播台和备注。待赛对阵可改时间、局数或“蓝红换边”。淘汰赛首轮直接指定战队时，系统与对方原签位互换。核对后点击“保存安排”。",
        "在“轮次总览”点选场次，检查晋级来源和比分。主导播按住载入已确定双方的对阵，完成每局后核对胜方和逐局档案。",
        "副台已完赛、没有单局归档时，主导播可输入最终比分与依据，点击“保存赛果并推进”。已有逐局数据时，请到“赛后收尾”修订胜方。",
        "修订人工比分需重新填写原因。要撤回，点击“撤销补录”，核对原因后确认。系统重算后续对阵，“逐局档案”保留修改记录。"
    ], "后续对阵已载入或完赛", "若修订会更改已载入或已记录的参赛双方，系统会阻止提交。请先核对受影响的场次，避免把原有赛果记到其他队伍名下。")

start = html.index('<section class="sheet" id="p40"')
end = html.index('<section class="sheet" id="p43"', start)
html = html[:start] + overview + batch + results + html[end:]
assert [int(i) for i in re.findall('data-page="([0-9]+)"', html)] == list(range(1, 50))
file = OUT / "观澜-2.1.2-用户使用手册.html"
file.write_text(html, encoding="utf-8")
print(file)
