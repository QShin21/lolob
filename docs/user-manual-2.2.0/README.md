# 观澜 2.2.0 用户使用手册

[下载 51 页 PDF](观澜-2.2.0-用户使用手册.pdf)

本版基于 2.1.2 离线手册修订。第 40–44 页按新的赛事中心重写，介绍新建赛事、赛程、赛果、对阵与分组调整、对阵图和调整记录。后续章节及其目录链接顺延两页，其余内容沿用前版。

图 28a–e 来自本版隔离环境的赛事中心，使用测试资料。其他截图沿用前版，来源见第 2 页。

## 重新生成

使用当前仓库的 `images/` 和上一版离线 HTML。安装项目依赖和 Playwright，设置 `RIFTCAST_PLAYWRIGHT_MODULE` 指向 Playwright 的 `index.mjs`，可用 `RIFTCAST_BROWSER_EXECUTABLE` 指定 Chromium。运行以下命令。

```powershell
python -X utf8 scripts/build-user-manual-220.py
node scripts/render-user-manual-210.mjs 2.2.0
```

离线 HTML 和分页检查结果写入 `verification-output/user-manual-2.2.0/`。PDF 写入本目录。重截界面时，先运行 `npm run build`，再执行 `node scripts/verify-tournaments-130.mjs`。截图在 `verification-output/release-2.2.0/tournaments/`，其中 `setup-groups-1600.png` 对应本目录的 `setup-1600.png`，`reflow-1600.png`、`result-1600.png`、`pairing-1600.png` 和 `bracket-1600.png` 同名。发布前复核页面与目录，发布后下载 PDF 并比对 SHA-256。
