"""Build 2.3.0 from the 2.2.0 manual. Remote collaboration is a new chapter after page 51."""
from pathlib import Path
import re
import runpy

ROOT = Path(__file__).resolve().parents[1]
previous = runpy.run_path(str(ROOT / "scripts/build-user-manual-220.py"))
html = previous["html"]
picture = previous["picture"]
picture.__globals__["ASSETS"] = ROOT / "docs/user-manual-2.3.0/images"
OUT = ROOT / "verification-output/user-manual-2.3.0"
OUT.mkdir(exist_ok=True, parents=True)


def replace(old, new, count=None):
    global html
    assert old in html, old
    assert count is None or html.count(old) == count, (old, html.count(old))
    html = html.replace(old, new)


for mark in ["观澜 2.2.0 用户使用手册", "观澜 2.2.0　 /　", "v2.2.0", "RiftCast-2.2.0-Setup", "GuanLan-2.2.0-Windows",
             "<b>2.2.0</b>", "本版对应观澜 2.2.0", "双方使用 2.2.0", "2.2.0 采用主控端直连通道"]:
    replace(mark, mark.replace("2.2.0", "2.3.0"))
replace(" / 51</span>", " / 56</span>")

# Cover, directory and provenance.
replace("主控端统一推流，协作者通过局域网或可达公网地址加入。", "主控端统一推流，解说和导播可以在外地用浏览器打开链接加入。", 1)
replace("团队协作见<a href=\"#p48\">第 48–51 页</a>。</p>", "团队协作见<a href=\"#p48\">第 48–51 页</a>，远端协作见<a href=\"#p52\">第 52–56 页</a>。</p>", 1)
replace("2.2.0 重做了赛事中心，新增自由调整对阵与分组、按时段排期和调整记录。操作见<a href=\"#p40\">第 40–44 页</a>。",
        "2.3.0 新增远端协作，解说和导播用浏览器打开链接就能加入，主控端不需要公网 IP。操作见<a href=\"#p52\">第 52–56 页</a>。", 1)
replace("图 28 系列取自 2.2.0 隔离测试，", "图 31–33 取自 2.3.0 隔离测试，其中的节目画面为示例截图，图 28 系列取自 2.2.0，", 1)
replace("协作者操作、恢复与排障</td></tr></tbody>",
        "协作者操作、恢复与排障</td></tr><tr><td><a href=\"#p52\">52–56</a></td><td>远端协作：中转、链接与权限、解说端和导播端、排障</td></tr></tbody>", 1)

# The LAN page of the workstation has a new name.
replace("入口　输出 → 协作", "入口　连接与输出 → 本地与局域网", 1)
replace("<b>输出 → 协作</b>", "<b>连接与输出 → 本地与局域网</b>", 1)
replace("<tr><td>团队协作</td><td>", "<tr><td>远端协作</td><td>解说和导播用浏览器打开链接加入，可以连麦、看节目画面和操作导播，见<a href=\"#p52\">第 52 页</a>。</td></tr><tr><td>团队协作</td><td>", 1)
replace("运营商共享地址、校园出口 NAT 和访问隔离会阻止直接接入。", "运营商共享地址、校园出口 NAT 和访问隔离会阻止直接接入，这时改用远端协作，见<a href=\"#p52\">第 52 页</a>。", 1)


def page(num, title, lead, body):
    return (f'<section class="sheet" id="p{num}" data-page="{num}"><div class="kicker">观澜 2.3.0　 /　远端协作</div>'
            f'<h2>{title}</h2><div class="lead">{lead}</div><div class="content">{body}</div>'
            f'<footer class="footer"><span>观澜 2.3.0 用户使用手册</span><span>{num} / 56</span></footer></section>')


def steps(*lines):
    return "<ol>" + "".join(f"<li>{line}</li>" for line in lines) + "</ol>"


def table(head, rows):
    return ("<table><thead><tr>" + "".join(f"<th>{cell}</th>" for cell in head) + "</tr></thead><tbody>"
            + "".join("<tr>" + "".join(f"<td>{cell}</td>" for cell in row) + "</tr>" for row in rows) + "</tbody></table>")


def note(title, text):
    return f'<aside class="note"><b>{title}</b><p>{text}</p></aside>'


pages = [
    page(52, "准备中转机", "主控端不需要公网 IP，也不用改路由器。中转机准备一次，以后一直可用。",
        table(["中转机的用途", "需要什么", "从外网放行"], [
            ["网页入口", "一台有公网 IP 和域名的服务器，负责打开链接和传送操作。带宽 3 Mbps 即可。", "TCP 443"],
            ["媒体中转", "一台有公网 IP 的服务器，或路由器有公网 IP 的常开电脑。双方无法直连时，声音和画面经它转发，每路高清画面约需上行 2.5 Mbps。", "UDP 3478、TCP 3478、UDP 50000–50100"],
        ])
        + steps(
            "在 Release 页面下载与机器对应的 <b>GuanLan-2.3.0-Relay</b> 压缩包，解压到单独的文件夹。",
            "在服务器上按包内“部署说明”运行 <b>guanlan-relay init</b>，用途选网页入口，填写域名。网页服务为这个域名配置证书，并转发到程序。",
            "在另一台电脑上双击 <b>guanlan-relay.exe</b>，用途选媒体中转，填写指向它的域名。家用宽带的公网 IP 会变，程序每 30 秒从域名读取一次当前地址。",
            "在路由器上把表中的端口转发到这台电脑，并允许程序通过 Windows 防火墙。电脑要关闭自动睡眠。",
            "在每台中转机本机打开 <b>http://127.0.0.1:8791/</b>，确认状态正常，复制以 GLR1. 开头的连接码。",
        )
        + note("连接码要保密", "连接码只填进主控端，不要发给解说和导播。泄露后在中转机上运行 rotate 更换，再到主控端更新。一台机器也可以同时承担两种用途。")),
    page(53, "主控端启动并发送链接", "入口　连接与输出 → 远端协作",
        picture("remote-host.png", "图 31　主控端的远端协作：中转状态、远端人员与通话设置")
        + steps(
            "粘贴连接码并点“添加”。两台中转机各添加一次。",
            "点“启动远端协作”，等状态显示“入口已连接”和“中转可到达”。",
            "填写对方的名字，选择席位，点“生成链接”，再把链接单独发给本人。解说选“解说”，其他人按负责的工作选导播席位。",
            "点“权限”可以逐项增减。通话分为不通话、仅通话、通话并进节目，进节目的声音最多同时 4 路。收回的权限立即生效。",
            "在“通话与返送”选择返送画面、清晰度和主控端麦克风。主控端监听要选一副节目没有采集的耳机。",
            "在“声音 → 混音台”单独调节每位解说的音量。远端人员旁的“禁麦”会同时切断他的通话和节目声音。",
        )
        + note("哪些操作只在主控端", "推流开关、推流码、OBS 设置和软件更新只能在主控端操作。远端断线时，节目和推流照常继续。")),
    page(54, "解说端", "用电脑版 Chrome 或 Edge 打开收到的链接，不用安装软件。",
        picture("remote-commentator.png", "图 32　解说端：节目画面、通话成员和自己的麦克风（节目画面为示例）")
        + steps(
            "允许使用麦克风，选择麦克风和耳机，播放测试音。戴好耳机后勾选确认，点“加入”。",
            "加入时麦克风是关的。点麦克风按钮或按空格开麦，按住 Esc 下方的 ~ 键可以临时静音。",
            "显示“正在播出 · 进节目”时，观众能听到你。显示“开麦中 · 仅通话”时，只有其他成员能听到。",
            "返送里没有你自己的声音。“音量”可以分别调节其他人和比赛声音，只影响你自己听到的。",
            "比赛开始后，右侧“选手数据”显示双方选手的补刀和经济。",
        )
        + note("一条链接只给一个人", "链接绑定第一次打开它的浏览器。换电脑、换浏览器或清除浏览器数据后，请主控端“换新链接”。")),
    page(55, "导播端", "只显示主控端授权的功能。",
        picture("remote-director.png", "图 33　导播端：节目与预监、切入节目、场景库和制作内容（节目画面为示例）")
        + steps(
            "先在“场景库”点一个场景，它会进入右侧的 PVW 预监。预监是排版示意，游戏画面与 OBS 合成以主控端为准。",
            "核对“本次待播内容”，其他人已保存的内容会一并切入。确认后点“切入节目”，左侧 PGM 显示节目画面。",
            "下方页签包括字幕、包装、赛事资料、BP、回放、播单和混音。改好后点“保存到待播”，切入后观众才会看到。",
            "“应急”里的操作点击后立即影响节目，例如回到比赛、切到备用画面和关闭选手画面。",
            "提示“配置已被其他人更新”时，你输入的内容仍在。核对最新内容后再保存。",
        )
        + note("权限被收回", "主控端收回某项权限后，对应功能会立即停用。没保存的文字还可以复制，再关闭该页签。")),
    page(56, "延迟、断线与排障", "远端协作出问题时，先看主控端的中转状态，再看对方的连接方式。",
        table(["现象", "处理"], [
            ["入口未连接", "检查主控端能否上网，服务器上的程序是否在运行，域名和证书是否有效。显示密钥不匹配时，更新连接码。"],
            ["入口正被另一台主控端使用", "两台电脑用了同一个连接码。要由这台接管，先停止远端协作，再重新启动。"],
            ["中转无法到达", "检查媒体中转的程序、路由器端口转发和防火墙。公网 IP 刚变化时，等域名更新后会自动恢复。"],
            ["一直显示“正在接通”", "双方无法直连，中转也不通。先处理“中转无法到达”，再刷新页面。"],
            ["画面卡顿或延迟高", "清晰度改为 480p，或不发送画面。人员旁标着“中转”时，会占用媒体中转的上行带宽。"],
            ["解说比画面慢半拍", "参考人员旁的“画面延迟”，填写“节目延后”。这项要在停止推流、录制和伴侣音画后修改，默认 0。"],
            ["远端听到自己的回声", "确认所有人都戴耳机。主控端监听不能使用节目采集的那个设备。"],
            ["听不到比赛声音", "在主控端打开“返送比赛声音”，并确认比赛声音从这台电脑的默认输出设备播放。"],
            ["提示已在另一台设备使用", "链接已绑定别的浏览器。主控端点“更多 → 换新链接”。"],
        ])
        + "<p>入口短时断开时，已经接通的声音和画面会继续，操作要等恢复后再做，页面会自动重连。主控端停止远端协作后，对方页面会等待，重新启动就能回来。主控端软件重启后，原来的链接仍可使用，要再次发送时需换新链接。</p>"
        + "<p>最多同时 8 人在线，其中 4 人的声音进节目。对方在外地时，正式播出前先用两个不同的网络演练一次，确认声音、画面和延迟。</p>"
        + note("安全", "媒体中转只转发加密后的声音和画面，看不到内容。网页入口会经手操作和赛事资料，请用自己的服务器。链接等同于席位，泄露后立即删除或换新。比赛结束后停止远端协作，不再需要的链接请删除。")),
]
end = html.index("</section>", html.index('<section class="sheet" id="p51"')) + len("</section>")
html = html[:end] + "".join(pages) + html[end:]
assert [int(i) for i in re.findall('data-page="([0-9]+)"', html)] == list(range(1, 57))
file = OUT / "观澜-2.3.0-用户使用手册.html"
file.write_text(html, encoding="utf-8")
print(file)
