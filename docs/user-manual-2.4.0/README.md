# 观澜 2.4.0 用户使用手册

[下载 59 页 PDF](观澜-2.4.0-用户使用手册.pdf)

本版基于 2.3.1 离线手册修订。第 4 页改为三步开播，新增第 57–59 页“自动化”，介绍自动导播、开播准备与一键操作。第 1、2、6、9、11、12、22、23、25、26、28–30、33、34、36、38、45–47 页更新了相关说明或截图。其余内容和页码沿用前版。

封面与图 01、15–17、19、20、26、29、30、34–37 取自本版隔离环境，使用示例队伍。截图机器没有随包 OBS，截图脚本按“组件已提供、尚未启动”显示引擎状态；图 35 使用模拟的 OBS 连接。

## 重新生成

安装项目依赖和 Playwright，设置 `RIFTCAST_PLAYWRIGHT_MODULE` 指向 Playwright 的 `index.mjs`，可用 `RIFTCAST_BROWSER_EXECUTABLE` 指定 Chromium。运行以下命令。

```powershell
npm run build
node scripts/capture-user-manual-240.mjs
python -X utf8 scripts/build-user-manual-240.py
node scripts/render-user-manual-210.mjs 2.4.0
```

离线 HTML 和分页检查结果写入 `verification-output/user-manual-2.4.0/`。PDF 写入本目录。发布前复核页面与目录，发布后下载 PDF 并比对 SHA-256。
