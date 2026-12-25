"""Build 2.4.0 from the 2.3.1 manual. Pages 57-59 are new; pages about starting, output, replay and series change in place."""
from base64 import b64encode
from pathlib import Path
import re
import runpy

ROOT = Path(__file__).resolve().parents[1]
html = runpy.run_path(str(ROOT / "scripts/build-user-manual-231.py"))["html"]
ASSETS = ROOT / "docs/user-manual-2.4.0/images"
OUT = ROOT / "verification-output/user-manual-2.4.0"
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


def steps(*lines):
    return "<ol>" + "".join(f"<li>{line}</li>" for line in lines) + "</ol>"


def table(head, rows):
    return ("<table><thead><tr>" + "".join(f"<th>{cell}</th>" for cell in head) + "</tr></thead><tbody>"
            + "".join("<tr>" + "".join(f"<td>{cell}</td>" for cell in row) + "</tr>" for row in rows) + "</tbody></table>")


def note(title, text):
    return f'<aside class="note"><b>{title}</b><p>{text}</p></aside>'


def body(num, title, lead, content):
    """Rewrite one page and keep its kicker and footer."""
    global html
    start = html.index(f'<section class="sheet" id="p{num}"')
    end = html.index('<footer class="footer">', start)
    kicker = re.search(r'<div class="kicker">.*?</div>', html[start:end])[0]
    html = (html[:start] + f'<section class="sheet" id="p{num}" data-page="{num}">{kicker}<h2>{title}</h2>'
            f'<div class="lead">{lead}</div><div class="content">{content}</div>' + html[end:])


for mark in ["观澜 2.3.1 用户使用手册", "观澜 2.3.1　 /　", "v2.3.1", "RiftCast-2.3.1-Setup", "GuanLan-2.3.1-Windows", "GuanLan-2.3.1-Relay",
             "<b>2.3.1</b>", "本版对应观澜 2.3.1", "双方使用 2.3.1", "2.3.1 采用主控端直连通道"]:
    replace(mark, mark.replace("2.3.1", "2.4.0"))
replace(" / 56</span>", " / 59</span>", 56)

# Cover, directory and provenance.
swap_picture("观澜 2.1.0 导播工作台 · 墨与信号", "studio.png", "观澜 2.4.0 导播工作台")
replace("首次演练见<a href=\"#p4\">第 4 页</a>", "第一次开播见<a href=\"#p4\">第 4 页</a>", 1)
replace("2.3.0 新增远端协作，解说和导播用浏览器打开链接就能加入，主控端不需要公网 IP。操作见<a href=\"#p52\">第 52–56 页</a>。",
        "2.4.0 简化了开播流程，新增“下一步”提示、快速开赛和自动导播。第一次使用从<a href=\"#p4\">第 4 页</a>开始，自动化说明见<a href=\"#p57\">第 57–59 页</a>。", 1)
replace("图 31–33 取自 2.3.0 隔离测试，", "图 01、15–17、19、20、26、29、30、34–37、第 30 页和封面取自 2.4.0 隔离环境，图 31–33 取自 2.3.0 隔离测试，", 1)
replace("远端协作：中转、链接与权限、解说端和导播端、排障</td></tr></tbody>",
        "远端协作：中转、链接与权限、解说端和导播端、排障</td></tr><tr><td><a href=\"#p57\">57–59</a></td><td>自动导播、开播准备与一键操作</td></tr></tbody>", 1)

replace("快速演练、安装启动、工作台与播控", "第一次开播、安装启动、工作台与播控", 1)

# Starting a broadcast.
body(4, "三步完成第一次开播", "跟着导播台顶部的“下一步”，每次只做一件事。",
     '<div class="flow"><span>快速开赛</span><i>→</i><span>切入节目</span><i>→</i><span>去开播</span></div>'
     + picture("quick-match.png", "图 34　快速开赛：填写两个队名，选择赛制", "wide")
     + steps(
         "打开观澜，确认左侧底部版本为 <b>2.4.0</b>。直播引擎、游戏采集、HUD 和系统声音会自动配置，英雄联盟客户端打开后自动连接。",
         "点击 <b>快速开赛</b>，填写蓝色方和红色方，选择赛制，点“准备这场比赛”。已有队伍沿用名单与队标，新队伍自动建立。",
         "看一眼右侧 PVW 预监，点击 <b>切入节目</b> 或按 <b>Ctrl+Enter</b>。左侧 PGM 是观众看到的画面。",
         "点击 <b>去开播</b>，填写推流地址或使用直播伴侣，见<a href=\"#p25\">第 25 页</a>和<a href=\"#p26\">第 26 页</a>。开播前戴耳机听一遍声音，需要解说时手动启用麦克风。",
         "第一次进入游戏后，回答“蓝色方是哪一队”。双方十名选手随即登记，之后换边按账号识别。",
         "一局结束后，客户端没有给出胜负时确认胜方。下一局选人开始时自动进入下一局。",
     )
     + note("正式比赛前先演练一次", "先不推流，用一局自定义比赛或回放走完整个流程，再录 30 秒回看声音和画面。需要完整资料、照片和赛程时，按<a href=\"#p8\">第 8–10 页</a>准备。正式开播还需完成<a href=\"#p36\">第 36 页</a>现场检查。"))
swap_picture("图 01　导播台全貌　隔离演示环境，OBS 尚未连接", "studio.png")
replace("新设备的“开始引导”也在这里。</td></tr>", "新设备的“开播准备”也在这里。</td></tr><tr><td>“下一步”</td><td>提示当前要做的一件事并给出按钮；右侧切换自动导播模式，清单图标打开“开播准备”。见<a href=\"#p57\">第 57 页</a>。</td></tr>", 1)
replace("整届赛事的排期、对阵和晋级使用“赛事中心”", "临时开赛可在导播台点击“快速开赛”，只需两个队名。整届赛事的排期、对阵和晋级使用“赛事中心”", 1)

# BP and series.
replace("逐个核对五名选手、分路和英雄。", "核对选手、分路和英雄。账号都已匹配时可点“确认全部匹配的 N 人”，有重复英雄或分路的行留给人工确认。", 1)
replace("进入下一局前完成胜方、终局记录和录像检查，再使用“下一局”；", "胜方确认后，客户端开始新一局选人时自动进入下一局，也可以手动点“进入下一局”。进入后核对蓝红方与录像；", 1)
replace("局间核对当前胜方、系列赛比分、BP 历史及录像后使用“下一局”，保持同一系列赛；按比赛安排换边并检查双方身份。",
        "局间核对当前胜方、系列赛比分、BP 历史及录像。客户端开始新一局选人时自动进入下一局，需要提前进入时手动点“进入下一局”；换边后检查双方身份。", 1)

# Picture, sound and output.
swap_picture("图 15　内置 OBS 与画面来源配置", "video.png")
replace("保持内置 OBS 模式，点击“启动内置引擎”，等待状态显示已连接；刷新状态检查连接结果。",
        "桌面版启动时会自动启动内置引擎并配置来源，等待状态显示已连接。没有启动时点击“启动内置引擎”。", 1)
swap_picture("图 16　采集设备与混音工作面", "audio.png")
swap_picture("图 17　RTMP 输出路径与本次凭据表单", "output.png")
replace("分别填写服务器与推流码，点击“应用推流配置”。活动输出或录制期间不能更改，按提示先停止再应用。",
        "把平台给出的完整地址粘贴到“RTMP 服务器”，服务器和推流码会自动分开；也可以分别填写。引擎会记住上次应用的配置，平台换了推流码时再填写新的。活动输出或录制期间不能更改。", 1)
replace("完成需要的 TAKE，再点击“开始 RTMP 推流”。", "完成需要的 TAKE，再点击“应用并开始推流”；沿用上次配置时按钮显示“开始 RTMP 推流”。", 1)
replace("复制直播姬当次提供的服务器和推流码，分别填写并保持原值。", "复制直播姬当次提供的服务器和推流码，粘贴后核对两栏与原值一致。", 1)
replace("在“输出 → 输出”选择“抖音直播伴侣”，按界面设为下一次输出。检查 OBS Virtual Camera 和 VB-CABLE 状态；已有有效设备可直接复用。",
        "在“输出 → 输出”选择“抖音直播伴侣”。推荐使用“窗口采集”并点击 <b>一键准备直播伴侣</b>：自动选择输出路径、检查音频设备、打开节目窗口并送出声音。随后在伴侣添加“窗口”素材，选择“RiftCast 节目输出”，麦克风按第 4 步选择。以下为虚拟摄像头方式的逐步操作。", 1)
swap_picture("图 19　Replay API 诊断与本机回放控制", "diagnostics.png")
replace("disabled 或 restart-required 时按提示启用并重新打开录像。", "提示接口未启用时，点击“一键启用回放接口”，再重新打开录像。首次写入前会在同一目录备份原配置。", 1)
swap_picture("图 20　节目包装与节目身份设置", "graphics.png")
swap_picture("图 29　节目包装工作面", "graphics.png")
swap_picture("图 30　镜头制作入口", "camera.png")
swap_picture("图 26　2.1.0 数据连接工作面", "connections.png", "图 26　数据连接工作面")
replace("打开本机英雄联盟客户端，进入“输出 → 数据连接”。", "打开本机英雄联盟客户端，观澜会自动连接。没有连上时进入“输出 → 数据连接”检查。", 1)
swap_picture("2.1.0 建立与加入协作；原有遥控席位继续保留", "lan.png", "建立与加入协作；开启局域网后可用邀请链接加入席位")
replace("资料／字幕／回放席</td><td>沿用邀请链接和席位权限，", "资料／字幕／回放席</td><td>先在本页点击“开启局域网协作”，立即生效；再用邀请链接加入，未配对的设备读不到节目资料。按席位权限", 1)

# Maintenance.
replace("<tr><td>经济或资源缺失</td>", "<tr><td>引擎意外退出</td><td>内置 OBS 会自动重启，十分钟内最多三次。恢复后解说麦克风保持静音，请打开麦克风、核对画面，再重新开始推流与录制。</td></tr><tr><td>经济或资源缺失</td>", 1)
replace("诊断是否 disabled、restart-required、not-running 或 unsupported；启用后重开录像并复检。", "在诊断页点击“一键启用回放接口”，重开录像并复检。", 1)
replace("□ TAKE 成功并核对节目版本；", "□ 自动导播模式已确认；TAKE 成功并核对节目版本；", 1)
replace("“帮助”中可重新打开首次引导、", "“帮助”中可打开开播准备、", 1)

pages = [
    (57, "自动导播", "入口　导播台顶部“下一步”右侧",
     picture("next-step.png", "图 35　“下一步”与自动导播模式　使用模拟的 OBS 状态")
     + table(["模式", "PVW 预监", "PGM 节目"], [
         ["手动", "人工选择", "人工切入"],
         ["自动准备（默认）", "BP、阵容、对局、赛后各准备一次", "人工切入"],
         ["全自动", "同上", "画面稳定后自动切入"],
     ])
     + "<ul><li>每个阶段只动作一次。人工选过画面或切过节目后，本阶段不再自动切换。</li>"
       "<li>技术暂停、播放回放片段、录像审看和正在切换时，自动导播等待。</li>"
       "<li>游戏数据中断时保持当前画面，数据恢复后不会重复切换。</li>"
       "<li>从第二局起，蓝红方由账号名单识别或人工核对后才会自动切入。看一眼预监并点击“切入节目”即为核对；换过边时先点“交换蓝红方”。</li>"
       "<li>软件在比赛中途重启后只准备预监，恢复时所处的阶段由人工切入。</li>"
       "<li>只有主机的主导播席可以更改模式。每次自动操作都写入操作记录。</li></ul>"
     + note("第一次使用全自动", "先在不推流时完整走一局，确认 BP、阵容、对局和赛后画面都符合预期。需要立即接管时，直接选择场景并切入节目，或把模式改为“手动”。")),
    (58, "开播准备与自动项", "入口　顶栏或“下一步”右侧的“开播准备”",
     picture("readiness.png", "图 36　开播准备：六项实时状态与自动化开关", "style-manager-figure readiness-figure")
     + table(["自动项", "什么时候生效"], [
         ["自动识别蓝红方", "双方各有至少三个已登记账号一致。"],
         ["自动进入下一局", "胜方已确认、系列赛未结束，并读取到新一局的选人内容。"],
         ["自动完成技术检查", "身份、数据、游戏采集和磁盘有实测依据；依据消失后撤回。声音、节目画面和平台接收由人工确认。"],
     ])
     + note("始终由人工操作", "开始与停止推流、启用麦克风、判定胜方。升级前已明确关闭的“自动识别蓝红方”保持关闭。")),
    (59, "一键操作与设置查找", "入口　连接与输出",
     picture("lan.png", "图 37　展开全部设置后的“本地与局域网”，可直接开启局域网协作")
     + "<p>左侧默认显示数据连接、画面、声音、输出四项。点击“全部设置”展开其余功能，或在搜索框输入“黑屏”“没声音”“推流码”“计分板”等词直接查找。</p>"
     + table(["操作", "位置", "说明"], [
         ["一键准备直播伴侣", "输出 → 抖音直播伴侣", "首次使用时 Windows 会请求授权，安装音频驱动后可能需要重启。开播仍在伴侣中操作。"],
         ["开启局域网协作", "本地与局域网", "立即生效，下次启动时保持。Windows 首次询问网络访问时选择允许。其他设备使用邀请链接打开。"],
         ["一键启用回放接口", "诊断", "备份并修改游戏配置，重新打开录像后生效。"],
         ["确认全部匹配的 N 人", "BP 阵容 → 最终归属", "一次确认账号已匹配的选手，冲突的行留给人工。"],
     ])),
]


def page(num, title, lead, content):
    return (f'<section class="sheet" id="p{num}" data-page="{num}"><div class="kicker">观澜 2.4.0　 /　自动化</div>'
            f'<h2>{title}</h2><div class="lead">{lead}</div><div class="content">{content}</div>'
            f'<footer class="footer"><span>观澜 2.4.0 用户使用手册</span><span>{num} / 59</span></footer></section>')


end = html.index("</section>", html.index('<section class="sheet" id="p56"')) + len("</section>")
html = html[:end] + "".join(page(*item) for item in pages) + html[end:]
replace("@media print{body{background:#fff}", ".readiness-figure img{max-height:118mm!important}\n@media print{body{background:#fff}", 1)
assert [int(i) for i in re.findall('data-page="([0-9]+)"', html)] == list(range(1, 60))
file = OUT / "观澜-2.4.0-用户使用手册.html"
file.write_text(html, encoding="utf-8")
print(file)
