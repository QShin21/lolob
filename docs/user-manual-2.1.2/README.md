# 观澜 2.1.2 用户使用手册

[下载 49 页 PDF](观澜-2.1.2-用户使用手册.pdf)

2.1.1 沿用了 2.1.0 的手册。本版基于该离线手册修订。更新安装入口、战队名单、观战数据、游戏窗口和 16∶10 下的计分板示例。第 40–42 页介绍赛事编辑、排期、晋级和人工赛果修订。后续章节及其目录链接顺延两页。

图 02、10、28a–c 分别来自本版隔离环境的战队资料库、浏览器 HUD 和赛事中心，使用测试资料。图 10 的游戏背景、选手肖像和小地图为边界校验用的模拟内容。其他工作台截图和历史示例沿用前版，来源见第 2 页。

## 重新生成

使用当前仓库的 `images/` 和上一版离线 HTML。安装项目依赖和 Playwright，设置 `RIFTCAST_PLAYWRIGHT_MODULE` 指向 Playwright 的 `index.mjs`，可用 `RIFTCAST_BROWSER_EXECUTABLE` 指定 Chromium。运行以下命令。

```powershell
python -X utf8 scripts/build-user-manual-212.py
node scripts/render-user-manual-210.mjs 2.1.2
```

离线 HTML 和分页检查结果写入 `verification-output/user-manual-2.1.2/`。PDF 写入本目录。重截界面时，先运行 `npm run build`，再执行 `node scripts/verify-tournaments-130.mjs` 和 `node scripts/verify-telemetry-hud.mjs`。核对 `verification-output/release-2.1.2/tournaments/` 中的四张同名截图，以及 `telemetry-hud/2880x1800-1920-image.png` 对应的 `live-1610.png`。发布前复核页面与目录，发布后下载 PDF 并比对 SHA-256。
