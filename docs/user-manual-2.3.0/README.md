# 观澜 2.3.0 用户使用手册

[下载 56 页 PDF](观澜-2.3.0-用户使用手册.pdf)

本版基于 2.2.0 离线手册修订。新增第 52–56 页“远端协作”，介绍中转机、链接与权限、解说端、导播端、延迟与排障。第 1、2、30、48、49 页更新了相关说明和链接，“协作”分区在本版改名为“本地与局域网”。其余内容沿用前版，页码不变。

图 31–33 来自本版隔离环境，使用示例队伍和模拟声音。其他截图沿用前版，来源见第 2 页。

## 重新生成

使用当前仓库的 `images/` 和上一版离线 HTML。安装项目依赖和 Playwright，设置 `RIFTCAST_PLAYWRIGHT_MODULE` 指向 Playwright 的 `index.mjs`，可用 `RIFTCAST_BROWSER_EXECUTABLE` 指定 Chromium。运行以下命令。

```powershell
python -X utf8 scripts/build-user-manual-230.py
node scripts/render-user-manual-210.mjs 2.3.0
```

离线 HTML 和分页检查结果写入 `verification-output/user-manual-2.3.0/`。PDF 写入本目录。重截界面时，先运行 `npm run build`，安装 Go 1.27，再执行 `node scripts/verify-remote-collaboration.mjs`。截图在 `verification-output/release-2.3.0/remote-collaboration/`。发布前复核页面与目录，发布后下载 PDF 并比对 SHA-256。
