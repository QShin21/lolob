# Builds and checks a release on a Windows x64 PC, from a clean checkout of one pushed commit.
# usage: pwsh scripts/release-windows.ps1 [-VerifyInstall]
# The PC may be in daily use: work runs below normal priority and the installed GUANLAN is left alone.
# -VerifyInstall also installs the result for the current user; use it only where nobody relies on GUANLAN.
param([switch]$VerifyInstall)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
[Console]::OutputEncoding = [Text.Encoding]::UTF8
(Get-Process -Id $PID).PriorityClass = 'BelowNormal'
Set-Location (Split-Path -Parent $PSScriptRoot)

$version = (Get-Content -Raw package.json | ConvertFrom-Json).version
if (-not $IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') { throw '请在 Windows x64 上构建。' }
if ((node -p 'process.versions.node.split(".")[0]') -ne '22') { throw '发布构建使用 Node.js 22，请把它放在 PATH 最前面。' }
if (-not (Get-Command go -ErrorAction SilentlyContinue)) { throw '编译中转程序需要 Go 1.27。' }
if (git status --porcelain) { throw '工作区有未提交的改动，请在干净的检出中构建。' }
$evidence = "verification-output/release-$version"
New-Item -ItemType Directory -Force $evidence | Out-Null
function Step([string]$Name, [scriptblock]$Work) {
  $watch = [Diagnostics.Stopwatch]::StartNew(); Write-Host "== $Name"
  & $Work
  Write-Host ("   完成，{0:n0} 秒" -f $watch.Elapsed.TotalSeconds)
}

Step '安装依赖' { npm ci --no-audit --no-fund }
Step '准备虚拟声卡安装包' { node scripts/ensure-vbcable.cjs }
Step '类型检查' { npm run check }
Step '内置素材' { npm run verify:builtin-assets; npm run prepare:champion-art -- --verify }
Step 'Windows 单元测试' {
  $tests = @(Get-ChildItem server -File -Filter '*.test.ts' | ForEach-Object FullName)
  node --import tsx --test --test-reporter=tap --test-concurrency=2 @tests 2>&1 | Tee-Object "$evidence/tests.txt" | Select-String '^not ok|^# (tests|pass|fail)' | ForEach-Object Line
}
Step '中转程序测试' { Push-Location relay; try { go vet ./...; go test -count=1 ./... } finally { Pop-Location } }
Step '更新交接' { npm run verify:update }
Step '构建安装包' { npm run release:win }
if ($VerifyInstall) { Step '安装与卸载入口' { ./scripts/install-local-release.ps1 -SkipLaunch } }
else { Write-Host '== 跳过安装检查：不改动这台电脑上已安装的观澜' }
if (-not $env:RIFTCAST_PLAYWRIGHT_MODULE) {
  Step '准备界面检查工具' {
    $env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = '1'
    npm install --prefix build/playwright --no-save --package-lock=false --no-audit --no-fund playwright@1.56.1
    $env:RIFTCAST_PLAYWRIGHT_MODULE = (Resolve-Path build/playwright/node_modules/playwright/index.mjs).Path
  }
}
Step '打包后的应用' { node scripts/verify-packaged-report-240.mjs }
Get-ChildItem "release/$version" -File | ForEach-Object { '{0,12:n0}  {1}' -f $_.Length, $_.Name }
