# 观澜 2.5.0 用户使用手册

[下载 59 页 PDF](观澜-2.5.0-用户使用手册.pdf)

本版基于 2.4.0 离线手册修订。第 5、39 页更新安装升级与检查更新，第 17 页更新局内计分板和选手画面开关，第 18、19 页更新风格包，第 34 页说明预监休眠，第 1、2、6、29、45 页更新了相关说明或截图。其余内容和页码沿用前版。

封面与图 01、10–12、20、27、29 取自本版隔离环境，使用示例队伍和模拟数据。图 27 的版本号与下载进度为示例。

## 重新生成

安装项目依赖和 Playwright，设置 `RIFTCAST_PLAYWRIGHT_MODULE` 指向 Playwright 的 `index.mjs`，可用 `RIFTCAST_BROWSER_EXECUTABLE` 指定 Chromium。运行以下命令。

```powershell
npm run build
node scripts/capture-user-manual-250.mjs
python -X utf8 scripts/build-user-manual-250.py
node scripts/render-user-manual-210.mjs 2.5.0
```

离线 HTML 和分页检查结果写入 `verification-output/user-manual-2.5.0/`。PDF 写入本目录。发布前复核页面与目录，发布后下载 PDF 并比对 SHA-256。
