"""Build 2.3.1 from the 2.3.0 manual. Page 56 gains the case of a proxy that rewrites the relay's address."""
from pathlib import Path
import runpy

ROOT = Path(__file__).resolve().parents[1]
html = runpy.run_path(str(ROOT / "scripts/build-user-manual-230.py"))["html"]
OUT = ROOT / "verification-output/user-manual-2.3.1"
OUT.mkdir(exist_ok=True, parents=True)


def replace(old, new, count=None):
    global html
    assert old in html, old
    assert count is None or html.count(old) == count, (old, html.count(old))
    html = html.replace(old, new)


for mark in ["观澜 2.3.0 用户使用手册", "观澜 2.3.0　 /　", "v2.3.0", "RiftCast-2.3.0-Setup", "GuanLan-2.3.0-Windows", "GuanLan-2.3.0-Relay",
             "<b>2.3.0</b>", "本版对应观澜 2.3.0", "双方使用 2.3.0", "2.3.0 采用主控端直连通道"]:
    replace(mark, mark.replace("2.3.0", "2.3.1"))

replace("<tr><td>一直显示“正在接通”</td>",
        "<tr><td>提示代理改写了中转域名</td><td>主控电脑的代理启用了 fake-ip。各端会自行解析域名，通常可以照常使用。仍接不通时，关闭两端的代理，或把中转域名加入代理的 fake-ip 排除名单。</td></tr>"
        "<tr><td>一直显示“正在接通”</td>", 1)
file = OUT / "观澜-2.3.1-用户使用手册.html"
file.write_text(html, encoding="utf-8")
print(file)
