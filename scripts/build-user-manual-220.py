"""Build 2.2.0 from the 2.1.2 manual. Only the event chapter and its references change."""
from pathlib import Path
import re
import runpy

ROOT = Path(__file__).resolve().parents[1]
previous = runpy.run_path(str(ROOT / "scripts/build-user-manual-212.py"))
html = previous["html"]
picture = previous["picture"]
picture.__globals__["ASSETS"] = ROOT / "docs/user-manual-2.2.0/images"
OUT = ROOT / "verification-output/user-manual-2.2.0"
OUT.mkdir(exist_ok=True, parents=True)


def replace(old, new):
    global html
    assert old in html, old
    html = html.replace(old, new)


# Attributions and installation steps. The 16:10 capture and its provenance stay with 2.1.2.
for mark in ["观澜 2.1.2 用户使用手册", "观澜 2.1.2　 /　", "v2.1.2", "RiftCast-2.1.2-Setup", "GuanLan-2.1.2-Windows",
             "<b>2.1.2</b>", "本版对应观澜 2.1.2", "双方使用 2.1.2", "2.1.2 采用主控端直连通道"]:
    replace(mark, mark.replace("2.1.2", "2.2.0"))
replace("2.1.2 增加赛事编辑、批量排期与名单维护，调整观战画面的布局。赛事中心操作见<a href=\"#p40\">第 40–42 页</a>。",
        "2.2.0 重做了赛事中心，新增自由调整对阵与分组、按时段排期和调整记录。操作见<a href=\"#p40\">第 40–44 页</a>。")
replace("图 02、10 和 28 系列取自 2.1.2 隔离测试，使用示例队伍和模拟场景。其余工作台截图沿用 2.1.0。",
        "图 28 系列取自 2.2.0 隔离测试，图 02 和 10 取自 2.1.2，均使用示例队伍和模拟场景。其余工作台截图沿用 2.1.0。")
replace("赛事设置、排期与晋级见<a href=\"#p40\">第 40–42 页</a>", "赛事中心见<a href=\"#p40\">第 40–44 页</a>")
replace("整届赛事的排期、对阵和晋级使用“赛事中心”，见<a href=\"#p40\">第 40–42 页</a>。",
        "整届赛事的排期、对阵和晋级使用“赛事中心”，见<a href=\"#p40\">第 40–44 页</a>。")
replace("<td>赛程和系列赛比分介绍。", "<td>赛程和系列赛比分介绍，可在“输出 → 节目包装”里只选一届赛事。")

# Two more event pages. Every later page and its links move with them.
replace("39–45", "39–47")
replace("46–49", "48–51")
for old in range(49, 42, -1):
    new = old + 2
    replace(f'id="p{old}" data-page="{old}"', f'id="p{new}" data-page="{new}"')
    html = html.replace(f'href="#p{old}"', f'href="#p{new}"').replace(f"第 {old} 页", f"第 {new} 页")
    replace(f">{old} / 49</span>", f">{new} / 49</span>")
replace(" / 49</span>", " / 51</span>")


def event_page(num, title, lead, image, steps, note, detail):
    items = "".join(f"<li>{line}</li>" for line in steps)
    return (f'<section class="sheet" id="p{num}" data-page="{num}"><div class="kicker">观澜 2.2.0　 /　赛事制作</div>'
            f'<h2>{title}</h2><div class="lead">{lead}</div><div class="content">{image}<ol>{items}</ol>'
            f'<aside class="note"><b>{note}</b><p>{detail}</p></aside></div>'
            f'<footer class="footer"><span>观澜 2.2.0 用户使用手册</span><span>{num} / 51</span></footer></section>')


pages = [
    event_page(40, "新建赛事", "入口　赛事 → 赛事中心 → 新建赛事",
        picture("setup-1600.png", "图 28a　选择赛制并手动分组，右侧预览随时更新"), [
            "第 1 步选队伍。勾选战队库里的战队，或点“粘贴名单”每行填一队。已有的战队按队名或缩写匹配，其余自动新建。名单顺序就是种子顺序，可以拖动、上移下移或随机抽签。",
            "第 2 步选赛制。每种赛制旁边写着总场数。小组赛可以按种子分组、随机抽签，也可以把队伍拖到其他组。",
            "第 3 步“名称与时间”填赛事名称、局数、首场时间、每日时段和直播台。有几个直播台，就可以同时进行几场。展开“预留时间与休息”可调整每种局数占用的分钟数。",
            "核对右侧的每天安排和首轮对阵，点“生成赛事”。节目画面保持原样。",
        ], "修改已有赛事", "点“编辑赛事”可改名称和未赛场次的局数。已有赛果时会直接打开第 3 步，队伍和赛制不能整体修改，单独换队见第 43 页。要沿用队伍另办一届，用“更多 → 复制新建”。"),
    event_page(41, "查看和安排赛程", "入口　赛事中心 → 赛程",
        picture("reflow-1600.png", "图 28b　按每日时段和直播台重排未赛场次，应用前先看每天的场数"), [
            "顶部的“现在”和“接下来”显示进行中和下一批比赛，点一下就能打开。下方按比赛日分组，打完的日期会收起。可以搜索队伍、轮次或直播台，也可以按状态筛选。轮空的场次平时不列出，选“轮空与无需进行”可以找到并调整对阵。",
            "赛程整体有变时，点“重排未赛场次”。填写开始时间、每日时段和直播台，核对每天的场数，展开明细可看每场的新旧时间，再点“应用新赛程”。已载入和已有赛果的场次保持原来的时间。",
            "只调整几场时，勾选比赛日或单场，再选“平移时间”“改直播台”或“改局数”。收起比赛日会取消其中的勾选。",
            "单场的时间、直播台、局数、名称和备注，在右侧“场次安排”里修改。切换到其他场次时，没保存的内容会保留。期间其他席位改过这一场时，会提示先载入最新内容。需要增加加赛或表演赛时，点工具栏的“加一场”，并选择是否计入积分。",
        ], "时间提示", "排期会避开同队连场和直播台冲突，也会等前序场次结束。预计超出当日时段的场次会单独提示。"),
    event_page(42, "记录赛果并载入导播台", "入口　赛事中心 → 点选一场比赛",
        picture("result-1600.png", "图 28c　选择比分，核对晋级去向后确认"), [
            "由导播台制作的比赛，按住“按住载入准备区”。每局结束后自动记分，整场打完后胜者自动晋级。",
            "副台或线下比赛直接点最终比分，核对下方写明的胜者和败者去向，再点“确认赛果”。备注可以不填。",
            "一方未到场时点“弃权判负”，选择弃权方并填写原因。",
            "记录后点“下一场”继续。填错时用“修改赛果”或“撤销赛果”，需要填写原因，后续对阵会重新计算。",
        ], "哪些场次不能直接改", "已有逐局记录的比赛，请载入后在“赛后收尾”修改胜方。如果修改会换掉后面一场已赛比赛的队伍，系统会指出是哪一场，请先处理那一场。赛果由当前主导播记录。"),
    event_page(43, "调整对阵、分组和队伍", "入口　赛事中心 → 场次的“对阵双方”；赛事中心 → 队伍",
        picture("pairing-1600.png", "图 28d　更换对手，应用前先看会改变哪些比赛"), [
            "打开一场未赛的比赛，展开“对阵双方”。每一侧可以指定战队、某场的胜者或败者、小组名次或轮空。勾选“与原场次互换”时，两场的队伍对调。点“应用对阵”生效，“恢复自动对阵”可以改回。",
            "“队伍 → 调整分组”里拖动队伍换组，拖到另一支队伍上可以互换。已在本组打过比赛的队伍不能换组。",
            "队伍右侧“更多”里有换队、退赛、加减分和同分时排在前面。换队后，已打的赛果和积分归入新队。退赛后，剩余比赛判对手获胜，瑞士轮后续轮次不再安排该队，之后可以恢复参赛。",
            "加减分和指定名次会列在该队资料上方，点“取消”可单独撤回。",
        ], "谁可以操作", "对阵、分组、加赛和排期由主导播或资料席操作。换队、退赛和加减分只能由当前主导播操作。已载入或已有赛果的场次不会被改动。"),
    event_page(44, "对阵图、积分与调整记录", "入口　赛事中心 → 对阵图；数据与归档",
        picture("bracket-1600.png", "图 28e　选中一场后，来路和去向会突出显示"), [
            "淘汰赛按晋级关系连线，虚线表示败者的去向。拖动画面查看其他轮次，或点“适合宽度”看全图。",
            "小组赛和循环赛显示积分表和交手成绩，粗线以上的队伍晋级。瑞士轮按战绩分组显示每一轮。",
            "点图里的任意一场，在右侧直接记录赛果或调整安排。",
            "“数据与归档”里有选手统计、逐局档案、调整记录和赛事素材。调整记录写明时间、操作席位和原因。最近一次对阵、分组或队伍调整可以点“撤销这次改动”，再点“确认撤销”。",
        ], "导出与收起", "“更多”里可以导出整届资料（ZIP）和统计表（CSV）。办完的赛事可以收起，资料都会保留，点赛事名称可以找回。"),
]
start = html.index('<section class="sheet" id="p40"')
end = html.index('<section class="sheet" id="p45"', start)
html = html[:start] + "".join(pages) + html[end:]
assert [int(i) for i in re.findall('data-page="([0-9]+)"', html)] == list(range(1, 52))
file = OUT / "观澜-2.2.0-用户使用手册.html"
file.write_text(html, encoding="utf-8")
print(file)
