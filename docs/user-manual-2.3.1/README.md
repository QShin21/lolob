# 观澜 2.3.1 用户使用手册

[下载 56 页 PDF](观澜-2.3.1-用户使用手册.pdf)

本版基于 2.3.0 离线手册修订。第 56 页“延迟、断线与排障”新增主控电脑的代理改写中转域名时的处理办法，版本号和下载链接同步更新。其余内容、截图和页码沿用 2.3.0。

## 重新生成

使用当前仓库的图片和上一版离线 HTML。安装项目依赖和 Playwright，设置 `RIFTCAST_PLAYWRIGHT_MODULE` 指向 Playwright 的 `index.mjs`，可用 `RIFTCAST_BROWSER_EXECUTABLE` 指定 Chromium。运行以下命令。

```powershell
python -X utf8 scripts/build-user-manual-231.py
node scripts/render-user-manual-210.mjs 2.3.1
```

离线 HTML 和分页检查结果写入 `verification-output/user-manual-2.3.1/`。PDF 写入本目录。发布前复核页面与目录，发布后下载 PDF 并比对 SHA-256。
