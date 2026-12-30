const { app, BrowserWindow, Menu, dialog, shell, ipcMain, screen, session, globalShortcut, desktopCapturer } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const projectRoot = path.resolve(__dirname, '..');
const dev = !app.isPackaged && process.env.RIFTCAST_DEV === '1';
if (app.isPackaged) {
  app.setName('观澜');
  app.setPath('userData', process.env.RIFTCAST_USER_DATA_DIR || path.join(app.getPath('appData'), 'RiftCast'));
}
const port = Number(process.env.PORT || 3888);
const serviceOrigin = `http://127.0.0.1:${port}`;
const rendererOrigin = dev ? 'http://127.0.0.1:5173' : serviceOrigin;
let mainWindow;
let serviceProcess;
let ownsService = false;
let quitting = false;
let stoppingService = false;
let logPath;
let exitApproved = false;
let desktopUpdater;
let updateCoordinator;
let capturePermissionUntil=0;
const capturePermissionAllowed=permission=>permission==='display-capture'||permission==='media'&&Date.now()<capturePermissionUntil;
const nativePreviewSources = new Map();
const nativePositionRequests = new Map();
const closingProjectors = new Map();
let previewOperations = Promise.resolve();
let projectorHelperPromise;
const programWindow = require('./program-window.cjs').createProgramWindow({ monitor: monitorRequest, command: projectorCommand });
const remoteEngine = require('./remote-engine.cjs').createRemoteEngine({
  BrowserWindow, session, desktopCapturer, serviceOrigin, exclusive: previewOperation, log: text => log(text),
  returnWindow: require('./program-window.cjs').createProgramWindow({ monitor: monitorRequest, command: projectorCommand, kind: 'return' }),
});
const sendToRenderer = require('./renderer-messages.cjs').createRendererMessenger({ getWindow: () => mainWindow, trusted: contents => trustedRenderer(contents) });
const backgroundKeys = require('./global-shortcuts.cjs').createGlobalShortcuts({
  registry: globalShortcut,
  authorize: verifyShortcutSeat,
  dispatch: event => { sendToRenderer('riftcast:global-shortcut', event); },
  changed: status => { sendToRenderer('riftcast:global-shortcut-status', status); },
});

function verifyShortcutSeat(token) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${serviceOrigin}/api/control/seat`, { timeout: 2000, headers: { 'X-Seat-Token': token } }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; if (body.length > 16384) req.destroy(new Error('席位响应无效')); });
      res.on('end', () => {
        try { if (res.statusCode !== 200) throw new Error(); resolve(JSON.parse(body)); }
        catch { reject(new Error('操作席位已失效，后台快捷键已关闭')); }
      });
      res.on('error', () => reject(new Error('席位连接中断，后台快捷键已关闭')));
    });
    req.on('timeout', () => req.destroy(new Error('席位验证超时，后台快捷键已关闭')));
    req.on('error', () => reject(new Error('席位连接中断，后台快捷键已关闭')));
  });
}

function previewOperation(operation) {
  const pending = previewOperations.then(operation);
  previewOperations = pending.catch(() => {});
  return pending;
}

function rendererOriginMatches(value) {
  try { return new URL(value).origin === rendererOrigin; } catch { return false; }
}

function trustedRenderer(contents, frame) {
  if (!mainWindow || mainWindow.isDestroyed() || contents !== mainWindow.webContents) return false;
  if (frame && frame !== contents.mainFrame) return false;
  return rendererOriginMatches(frame ? frame.url : contents.getURL());
}

function monitorRequest(kind, open, release) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ kind, open, release });
    const req = http.request(`${serviceOrigin}/api/obs/engine/monitor`, {
      method: 'POST', timeout: 12000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, res => {
      let response = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        response += chunk;
        if (response.length > 8192) req.destroy(new Error('OBS 实时显示响应过大'));
      });
      res.on('end', () => {
        try {
          const data = JSON.parse(response);
          if (release && res.statusCode === 200) { resolve(data); return; }
          if (res.statusCode !== 200 || typeof data.projectorTitle !== 'string' || !data.projectorTitle || data.projectorTitle.length > 200) {
            reject(new Error('OBS 实时显示尚未就绪')); return;
          }
          resolve(data);
        } catch { reject(new Error('OBS 实时显示响应无效')); }
      });
      res.on('error', () => reject(new Error('OBS 实时显示连接失败')));
    });
    req.on('timeout', () => req.destroy(new Error('OBS 实时显示准备超时')));
    req.on('error', () => reject(new Error('OBS 实时显示连接失败')));
    req.end(body);
  });
}

async function projectorCommand(command, args) {
  projectorHelperPromise ??= require('../scripts/build-obs-projector-helper.cjs').ensureProjectorHelper();
  const executable = await projectorHelperPromise;
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [command, ...args.map(String)], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', errorOutput = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('OBS 显示窗口管理超时')); }, 5000);
    child.stdout.on('data', chunk => { output += chunk; if (output.length > 65536) child.kill(); });
    child.stderr.on('data', chunk => { if (errorOutput.length < 4096) errorOutput += chunk; });
    child.once('error', () => { clearTimeout(timer); reject(new Error('OBS 显示窗口管理不可用')); });
    // A short native process can exit before Windows finishes draining stdout.
    // Wait for close so the complete JSON response has arrived.
    child.once('close', code => {
      clearTimeout(timer);
      try { if (code !== 0) throw new Error(); resolve(JSON.parse(output)); }
      catch {
        let reason = 'invalid_response';
        try {
          const value = JSON.parse(errorOutput || output).error;
          if (typeof value === 'string' && /^[a-z0-9_-]{1,100}$/.test(value)) reason = value;
        } catch {}
        log(`OBS 显示窗口管理失败：${command}，返回码 ${code ?? 'unknown'}，原因 ${reason}`);
        reject(Object.assign(new Error('OBS 显示窗口管理失败'), { code: reason }));
      }
    });
  });
}

function nativeHostHandle() {
  const handle = mainWindow.getNativeWindowHandle();
  return String(handle.length === 8 ? handle.readBigUInt64LE() : handle.readUInt32LE());
}

function nativePreviewBounds(bounds) {
  if (!bounds || typeof bounds !== 'object') throw new Error('OBS 显示区域无效');
  const values = ['x', 'y', 'width', 'height'].map(key => bounds[key]);
  if (!values.every(value => typeof value === 'number' && Number.isFinite(value)) ||
      bounds.x < 0 || bounds.y < 0 || bounds.width < 32 || bounds.height < 18) throw new Error('OBS 显示区域无效');
  const viewport = [bounds.viewportWidth, bounds.viewportHeight, bounds.devicePixelRatio];
  if (!viewport.every(value => typeof value === 'number' && Number.isFinite(value) && value > 0) ||
      bounds.viewportWidth > 16384 || bounds.viewportHeight > 16384) throw new Error('OBS 工作台尺寸无效');
  const zoom = mainWindow.webContents.getZoomFactor();
  const content = mainWindow.getContentBounds();
  if (bounds.viewportWidth > content.width / zoom + 1 || bounds.viewportHeight > content.height / zoom + 1 ||
      bounds.x + bounds.width > bounds.viewportWidth + 1 || bounds.y + bounds.height > bounds.viewportHeight + 1) throw new Error('OBS 显示区域超出工作台');
  const scale = screen.getDisplayMatching(mainWindow.getBounds()).scaleFactor * zoom;
  if (Math.abs(bounds.devicePixelRatio - scale) > 0.05) throw new Error('工作台显示缩放正在更新，请稍后重试');
  return { x: Math.round(bounds.x * scale), y: Math.round(bounds.y * scale), width: Math.round(bounds.width * scale), height: Math.round(bounds.height * scale),
    viewportWidth: Math.round(bounds.viewportWidth * scale), viewportHeight: Math.round(bounds.viewportHeight * scale) };
}

async function embedProjector(prepared, bounds) {
  const area = nativePreviewBounds(bounds);
  return projectorCommand('embed', ['--pid', prepared.obsProcessId, '--kind', prepared.kind, '--hwnd', prepared.hwnd,
    '--host-hwnd', nativeHostHandle(), '--host-pid', process.pid,
    '--x', area.x, '--y', area.y, '--width', area.width, '--height', area.height,
    '--viewport-width', area.viewportWidth, '--viewport-height', area.viewportHeight]);
}

async function closeProjector(prepared) {
  closingProjectors.set(prepared.kind, prepared);
  const deadline = Date.now() + 3000;
  try {
    while (Date.now() < deadline) {
      const result = await projectorCommand('close', ['--pid', prepared.obsProcessId, '--kind', prepared.kind, '--hwnd', prepared.hwnd]);
      if (result.closed) {
        if (closingProjectors.get(prepared.kind) === prepared) closingProjectors.delete(prepared.kind);
        return true;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  } catch { /* A disconnected OBS may already have closed the projector. */ }
  return false;
}

function installPreviewBridge() {
  let captureSelection;
  const captureSources = () => desktopCapturer.getSources({types:['window','screen'],thumbnailSize:{width:0,height:0}});
  ipcMain.handle('riftcast:capture-sources', async event => {
    if(!trustedRenderer(event.sender,event.senderFrame))throw new Error('窗口采集请求来源无效');
    return (await captureSources()).map(source=>({id:source.id,name:source.name}));
  });
  ipcMain.handle('riftcast:capture-select', async (event,id,audio) => {
    if(!trustedRenderer(event.sender,event.senderFrame)||typeof id!=='string'||typeof audio!=='boolean')throw new Error('窗口采集请求无效');
    if(!(await captureSources()).some(source=>source.id===id))throw new Error('共享窗口已关闭，请重新读取');
    captureSelection={id,audio,at:Date.now()};
    capturePermissionUntil=Date.now()+15000;
  });
  mainWindow.webContents.session.setDisplayMediaRequestHandler(async (request,callback)=>{
    const selection=captureSelection;captureSelection=undefined;
    if(!selection||Date.now()-selection.at>15000||request.frame!==mainWindow.webContents.mainFrame||!rendererOriginMatches(request.securityOrigin)){capturePermissionUntil=0;callback(null);return;}
    try{const source=(await captureSources()).find(item=>item.id===selection.id);if(!source){callback(null);return;}callback({video:source,...(selection.audio?{audio:'loopback'}:{})});}catch{callback(null);}finally{capturePermissionUntil=0;}
  });
  ipcMain.handle('riftcast:update', (event, action) => {
    if (!trustedRenderer(event.sender, event.senderFrame) || !['status','check','download','cancel','show-file','update'].includes(action)) throw new Error('应用更新请求来源或操作无效');
    desktopUpdater ??= require('./update-service.cjs').createUpdateService({currentVersion:app.getVersion(),downloadsDir:app.getPath('downloads')});
    updateCoordinator ??= require('./update-coordinator.cjs').createUpdateCoordinator(desktopUpdater, async artifact => {
      if (!app.isPackaged || process.platform !== 'win32') throw new Error('请在已安装的 Windows 桌面版中执行更新');
      const {assertUpdateCanInstall}=require('./update-coordinator.cjs');
      assertUpdateCanInstall(await engineStatus(), ownsService, programWindow.owned);
      const started=Math.round(Date.now()-process.uptime()*1000);
      const installDir = path.dirname(process.execPath);
      // The pinned NSIS builder uses executableName for the uninstaller filename.
      const installed = ['Uninstall RiftCast.exe', 'Uninstall GuanLan.exe']
        .some(name => fs.existsSync(path.join(installDir, name)));
      const handshakeDir=fs.mkdtempSync(path.join(app.getPath('temp'),'riftcast-update-')),readyFile=path.join(handshakeDir,'ready');
      const env={...process.env,RIFTCAST_UPDATE_HELPER:path.join(__dirname,'update-launcher.ps1'),RIFTCAST_UPDATE_INSTALLER:artifact.path,RIFTCAST_UPDATE_PARENT_ID:String(process.pid),RIFTCAST_UPDATE_PARENT_STARTED:String(started),RIFTCAST_UPDATE_SHA256:artifact.sha256,RIFTCAST_UPDATE_INSTALL_DIR:installed?installDir:'',RIFTCAST_UPDATE_RESTART:installed?process.execPath:'',RIFTCAST_UPDATE_READY_FILE:readyFile};
      try {
        const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'update-bootstrap.ps1')],{windowsHide:true,stdio:'ignore',env});
        await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(new Error('无法启动更新助手，请重试')));});
      } finally { try{fs.unlinkSync(readyFile);}catch{} try{fs.rmdirSync(handshakeDir);}catch{} }
      exitApproved=true;app.quit();
    });
    if(action==='update') return updateCoordinator.start();
    if(updateCoordinator.busy() && ['check','download'].includes(action)) throw new Error('已有更新操作正在进行');
    if(action==='show-file') { const file=desktopUpdater.readyPath();if(!file)throw new Error('请先下载并校验安装包');shell.showItemInFolder(file);return desktopUpdater.status(); }
    return desktopUpdater[action]();
  });
  ipcMain.handle('riftcast:global-shortcuts', (event, request) => {
    if (!trustedRenderer(event.sender, event.senderFrame)) throw new Error('后台快捷键请求来源无效');
    return backgroundKeys.configure(request);
  });
  remoteEngine.register(ipcMain);
  // A service started outside this window cannot reach it, so the workbench asks for the engine instead.
  ipcMain.handle('riftcast:remote-engine', async event => {
    if (!trustedRenderer(event.sender, event.senderFrame)) throw new Error('通话引擎请求来源无效');
    if (remoteEngine.running) return;
    const response = await fetch(`${serviceOrigin}/api/remote/engine`, { signal: AbortSignal.timeout(4000) });
    if (response.ok) remoteEngine.set(true, String((await response.json()).url));
  });
  ipcMain.handle('riftcast:program-window', (event, action) => {
    if (!trustedRenderer(event.sender, event.senderFrame) || !['open', 'close', 'status'].includes(action)) throw new Error('节目窗口请求无效');
    return previewOperation(() => programWindow[action]());
  });
  // Only the two projector windows owned by the embedded OBS can enter this host.
  ipcMain.handle('riftcast:choose-path', async (event, kind) => {
    if (!trustedRenderer(event.sender, event.senderFrame) || !['game','lockfile'].includes(kind)) throw new Error('无效的路径选择请求');
    const result = await dialog.showOpenDialog(mainWindow, {title:kind==='game'?'选择英雄联盟安装目录':'选择客户端 lockfile',properties:[kind==='game'?'openDirectory':'openFile']});
    return result.canceled ? null : result.filePaths[0] || null;
  });
  ipcMain.handle('riftcast:open-logs', async event => {
    if (!trustedRenderer(event.sender,event.senderFrame)) throw new Error('无效的日志请求');
    return shell.openPath(logPath);
  });
  ipcMain.handle('riftcast-preview:release', (event, kind) => {
    if (!trustedRenderer(event.sender, event.senderFrame) || !['preview', 'program'].includes(kind)) return;
    // Cancel queued layout updates before waiting for the native operation queue.
    nativePositionRequests.delete(kind);
    return previewOperation(async () => {
      const prepared = nativePreviewSources.get(kind);
      nativePreviewSources.delete(kind);
      if (prepared && !await closeProjector(prepared)) return;
      // The preview page may unload once no display shows it. A missed notice only keeps it loaded.
      if (kind === 'preview') await monitorRequest(kind, undefined, true).catch(() => {});
    });
  });
  ipcMain.handle('riftcast-preview:embed', (event, kind, bounds) => previewOperation(async () => {
    if (!trustedRenderer(event.sender, event.senderFrame) || !['preview', 'program'].includes(kind)) throw new Error('OBS 显示请求无效');
    nativePreviewBounds(bounds);
    const metadata = await monitorRequest(kind, false);
    if (!Number.isInteger(metadata.obsProcessId) || metadata.obsProcessId < 1) throw new Error('原生实时显示需要内置 OBS 引擎');
    const closing = closingProjectors.get(kind);
    if (closing?.obsProcessId === metadata.obsProcessId && !await closeProjector(closing)) throw new Error('OBS 显示窗口正在关闭，请稍后重试');
    if (closing && closing.obsProcessId !== metadata.obsProcessId) closingProjectors.delete(kind);
    const tracked = nativePreviewSources.get(kind);
    if (tracked?.obsProcessId === metadata.obsProcessId) {
      if (!trustedRenderer(event.sender, event.senderFrame) || quitting) throw new Error('工作台已关闭');
      try { await embedProjector(tracked, bounds); }
      catch (error) {
        // An OBS projector can disappear without changing the process id.
        // Discard its stale handle so the next acquisition can open a display.
        if (nativePreviewSources.get(kind) === tracked) {
          nativePreviewSources.delete(kind);
          await closeProjector(tracked);
        }
        throw error;
      }
      tracked.bounds = { ...bounds };
      return { fps: metadata.fps, transport: 'native' };
    }
    if (tracked) { nativePreviewSources.delete(kind); await closeProjector(tracked); }
    const titles = Array.isArray(metadata.projectorTitles) ? metadata.projectorTitles : [metadata.projectorTitle];
    const find = () => projectorCommand('find', ['--pid', metadata.obsProcessId, '--kind', kind]);
    const existingWindows = (await find()).windows;
    const previousHandles = new Set(existingWindows.map(candidate => String(candidate.hwnd)));
    const matches = candidate => candidate.kind === kind && titles.includes(candidate.title);
    const prepare = candidate => ({ kind, obsProcessId: metadata.obsProcessId, hwnd: String(candidate.hwnd), bounds: { ...bounds }, transport: 'native' });
    let projector = existingWindows.find(matches);
    let opened = false;
    let prepared;
    const restoreFocus = mainWindow.isFocused();
    try {
      if (!projector) {
        // The renderer can leave while OBS creates the window. Keep the
        // pre-open inventory so cancellation can reclaim only this new display.
        opened = true;
        await monitorRequest(kind, true);
      }
      const deadline = Date.now() + 6000;
      while (!projector && Date.now() < deadline) {
        if (!trustedRenderer(event.sender, event.senderFrame) || quitting) throw new Error('工作台已关闭');
        projector = (await find()).windows.find(matches);
        if (!projector) await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (!projector) throw new Error('OBS 原生显示尚未就绪');
      prepared = prepare(projector);
      if (!trustedRenderer(event.sender, event.senderFrame) || quitting) throw new Error('工作台已关闭');
      await embedProjector(prepared, bounds);
      nativePreviewSources.set(kind, prepared);
      if (restoreFocus) mainWindow.focus();
      return { fps: metadata.fps, transport: 'native' };
    } catch (error) {
      if (prepared) await closeProjector(prepared);
      else if (opened) {
        // No handle was registered yet. A queued OBS UI operation may finish
        // shortly after cancellation; do not leave its top-level window behind.
        const cleanupDeadline = Date.now() + 1500;
        try {
          while (Date.now() < cleanupDeadline) {
            const candidate = (await find()).windows.find(value => matches(value) && !previousHandles.has(String(value.hwnd)) &&
              ![...nativePreviewSources.values()].some(source => source.obsProcessId === metadata.obsProcessId && source.hwnd === String(value.hwnd)));
            if (candidate) { await closeProjector(prepare(candidate)); break; }
            await new Promise(resolve => setTimeout(resolve, 100));
          }
        } catch { /* An exited owned OBS has already reclaimed its windows. */ }
      }
      throw error;
    }
  }));
  ipcMain.handle('riftcast-preview:position', (event, kind, bounds) => {
    if (!trustedRenderer(event.sender, event.senderFrame) || !['preview', 'program'].includes(kind)) throw new Error('OBS 显示请求无效');
    const prepared = nativePreviewSources.get(kind);
    if (!prepared) return;
    const pending = nativePositionRequests.get(kind);
    if (pending?.prepared === prepared) {
      pending.event = event;
      pending.bounds = { ...bounds };
      pending.dirty = true;
      return pending.promise;
    }
    const request = { event, prepared, bounds: { ...bounds }, dirty: true };
    nativePositionRequests.set(kind, request);
    request.promise = previewOperation(async () => {
      try {
        // Window resizing can publish many rectangles while one helper runs.
        // Keep only the latest rectangle, with one operation per monitor.
        while (nativePositionRequests.get(kind) === request && nativePreviewSources.get(kind) === prepared && request.dirty) {
          if (!trustedRenderer(request.event.sender, request.event.senderFrame) || quitting) break;
          const nextBounds = request.bounds;
          request.dirty = false;
          await embedProjector(prepared, nextBounds);
          if (nativePositionRequests.get(kind) === request && nativePreviewSources.get(kind) === prepared &&
              trustedRenderer(request.event.sender, request.event.senderFrame)) prepared.bounds = nextBounds;
        }
      } catch (error) {
        if (nativePreviewSources.get(kind) === prepared && nativePositionRequests.get(kind) === request) {
          // A native child must never remain at stale coordinates over another UI.
          nativePreviewSources.delete(kind);
          nativePositionRequests.delete(kind);
          await closeProjector(prepared);
        }
        throw error;
      } finally {
        if (nativePositionRequests.get(kind) === request) nativePositionRequests.delete(kind);
      }
    });
    return request.promise;
  });
  mainWindow.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (!isMainFrame || isInPlace) return;
    backgroundKeys.disable('界面正在重新载入，后台快捷键已关闭');
    nativePositionRequests.clear();
    void previewOperation(async () => {
      const projectors = [...nativePreviewSources.values()];
      nativePreviewSources.clear();
      let closed = true;
      for (const projector of projectors) if (!await closeProjector(projector) && projector.kind === 'preview') closed = false;
      if (closed) await monitorRequest('preview', undefined, true).catch(() => {});
    });
  });
  mainWindow.webContents.on('render-process-gone', () => backgroundKeys.disable('界面进程已结束，后台快捷键已关闭'));
}

function engineStatus() {
  return new Promise((resolve) => {
    const req = http.get(`${serviceOrigin}/api/obs/engine`, { timeout: 2000 }, (res) => {
      let body = '';
      res.on('data', chunk => { body += chunk; if (body.length > 65536) req.destroy(); });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch { resolve(null); } });
      res.on('error', () => resolve(null));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

function redact(value) {
  return String(value)
    .replace(/(["'](?:password|token|secret|authorization|obsPassword)["']\s*:\s*)"(?:\\.|[^"\\])*"/gi, '$1"[已隐藏]"')
    .replace(/(authorization\s*[:=]\s*)(?:Basic|Bearer)\s+\S+/gi, '$1[已隐藏]')
    .replace(/((?:password|token|secret|authorization|obsPassword)\s*["']?\s*[:=]\s*["']?)[^\s,"'}]+/gi, '$1[已隐藏]')
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[已隐藏]@');
}

function log(message) {
  const entry = `[${new Date().toISOString()}] ${redact(message)}\n`;
  try { if (logPath) fs.appendFileSync(logPath, entry, 'utf8'); } catch { /* Logging must not prevent shutdown. */ }
  process.stdout.write(entry);
}

function health() {
  return new Promise((resolve) => {
    const req = http.get(`${serviceOrigin}/api/health`, { timeout: 900 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
        if (body.length > 8192) { req.destroy(); resolve({ available: true, ours: false }); }
      });
      res.on('end', () => {
        try {
          const payload = JSON.parse(body);
          resolve({ available: true, ours: res.statusCode === 200 &&
            (payload.service === 'riftcast-director' || payload.app === 'riftcast-director'),
            lanEnabled: payload.lanEnabled === true });
        } catch { resolve({ available: true, ours: false }); }
      });
      res.on('error', () => resolve({ available: true, ours: false }));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve({ available: false, ours: false }));
  });
}

async function ensureService() {
  const existing = await health();
  if (existing.ours) {
    if (app.isPackaged) throw new Error('已有观澜数据服务正在运行。请先关闭原导播窗口或启动脚本，再打开 Release 版，以使用本版程序和赛事数据。');
    if (process.env.ENABLE_LAN === '1' && !existing.lanEnabled) {
      throw new Error('已有观澜服务仅允许本机访问。请先关闭原服务，再用 -Lan 重新启动以开启局域网。');
    }
    log('复用已运行的观澜服务；关闭桌面窗口会保留该服务。');
    return;
  }
  if (existing.available) throw new Error(`端口 ${port} 已被其他服务占用，请先释放端口或用 PORT 指定其他端口。`);
  if (!app.isPackaged && !fs.existsSync(path.join(projectRoot, 'node_modules', 'tsx'))) {
    throw new Error('缺少项目依赖。请在项目目录运行 npm install。');
  }
  // Electron becomes a Node runtime only with ELECTRON_RUN_AS_NODE=1.
  const serviceArguments = app.isPackaged ? [path.join(projectRoot, 'server', 'index.mjs')] : ['--import', 'tsx', path.join(projectRoot, 'server', 'index.ts')];
  serviceProcess = spawn(process.execPath, serviceArguments, {
    cwd: projectRoot,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_ENV: 'production', PORT: String(port), RIFTCAST_OBS_AUTOSTART: process.env.RIFTCAST_OBS_AUTOSTART ?? '1' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  });
  ownsService = true;
  let startupError;
  let exited = false;
  serviceProcess.stdout.on('data', (chunk) => log(`服务: ${chunk.toString().trimEnd()}`));
  serviceProcess.stderr.on('data', (chunk) => log(`服务: ${chunk.toString().trimEnd()}`));
  serviceProcess.on('message', message => {
    if (message && message.type === 'riftcast-remote-engine' && mainWindow && !quitting) remoteEngine.set(message.active === true, String(message.url ?? ''));
  });
  serviceProcess.on('error', (error) => { startupError = error; log(`服务启动失败: ${error.message}`); });
  serviceProcess.on('exit', (code) => {
    exited = true;
    void remoteEngine.stop();
    log(`本窗口启动的服务已退出，代码 ${code ?? 'unknown'}。`);
    if (!quitting && mainWindow && !mainWindow.isDestroyed()) {
      dialog.showMessageBox(mainWindow, {
        type: 'error', title: '观澜服务已停止',
        message: '本地数据服务已停止，请关闭窗口后重新启动。',
        detail: `日志位置：${logPath}`, buttons: ['知道了'],
      });
    }
  });
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (startupError) throw startupError;
    if (exited) throw new Error('本地数据服务启动后立即退出。');
    if ((await health()).ours) { log('本地数据服务已就绪。'); return; }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  throw new Error('等待本地数据服务超时，请查看日志。');
}

function stopOwnedService() {
  if (!ownsService || !serviceProcess || serviceProcess.exitCode !== null || serviceProcess.killed) return Promise.resolve();
  const ownedProcess = serviceProcess;
  log('正在保存数据并停止本窗口启动的本地数据服务。');
  return new Promise((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      resolve();
    };
    const terminate = () => {
      if (!ownedProcess.killed) ownedProcess.kill('SIGTERM');
      finish();
    };
    const timeout = setTimeout(() => {
      log('服务关闭等待超时，正在结束本窗口启动的服务进程。');
      terminate();
    }, 55000);
    ownedProcess.once('exit', finish);
    if (ownedProcess.connected) {
      try { ownedProcess.send({ type: 'riftcast-shutdown' }, (error) => { if (error) terminate(); }); }
      catch { terminate(); }
    } else terminate();
  });
}

function openExternal(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
    if (parsed.username || parsed.password) return;
    shell.openExternal(parsed.href).catch((error) => log(`打开链接失败: ${error.message}`));
  } catch { /* Ignore malformed or unsupported URLs. */ }
}

// Window and taskbar icon for source runs; packaged builds also carry it in the executable.
function windowIcon() {
  const file = path.join(__dirname, '..', 'dist', 'brand', 'icon-256.png');
  return fs.existsSync(file) ? file : undefined;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1600, height: 1000, minWidth: 1080, minHeight: 720,
    title: '观澜 · 英雄联盟赛事导播', backgroundColor: '#0e0f11', show: false, icon: windowIcon(),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, preload: path.join(__dirname, 'preload.cjs') },
  });
  installPreviewBridge();
  mainWindow.webContents.session.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
    if (!trustedRenderer(contents) || !details.isMainFrame) return false;
    return (permission==='clipboard-sanitized-write'||capturePermissionAllowed(permission)) && rendererOriginMatches(requestingOrigin);
  });
  mainWindow.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(trustedRenderer(contents) && details.isMainFrame !== false &&
      (!details.securityOrigin || rendererOriginMatches(details.securityOrigin)) &&
      (!details.requestingUrl || rendererOriginMatches(details.requestingUrl)) &&
      (permission==='clipboard-sanitized-write'||capturePermissionAllowed(permission)));
  });
  mainWindow.webContents.once('did-finish-load', () => log(`导播界面已载入：${rendererOrigin}`));
  mainWindow.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    try {
      if (new URL(url).origin === rendererOrigin) return;
    } catch { /* Navigation is blocked below. */ }
    event.preventDefault();
    openExternal(url);
  });
  mainWindow.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (!isMainFrame || code === -3 || quitting) return;
    log(`界面载入失败，错误代码 ${code}。`);
    dialog.showMessageBox(mainWindow, { type: 'error', title: '界面载入失败',
      message: dev ? '请先运行 npm run dev，确保 5173 界面服务正在运行。' : '请运行 npm run build 后重新启动。',
      detail: `日志位置：${logPath}`, buttons: ['知道了'] });
    mainWindow.show();
  });
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    // A Windows launcher with SW_HIDE can suppress the process's first show.
    // Repeat on the next task so the desktop host is actually available to OBS.
    setImmediate(() => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show(); });
  });
  mainWindow.on('close', (event) => {
    if (exitApproved || quitting || !ownsService) return;
    event.preventDefault();
    void engineStatus().then(async (status) => {
      if (programWindow.owned || !status || (status.mode === 'embedded' && (status.streamActive || status.recordActive || status.virtualCamActive === true || status.companionAudio?.managing || status.companionAudio?.active || (status.running && (!status.connected || status.virtualCamActive === null))))) {
        const answer = await dialog.showMessageBox(mainWindow, {
          type: 'question', title: '确认退出导播', message: status?.connected ? '退出会停止推流、伴侣音画输出和录制。抖音直播间请先在直播伴侣中结束直播。' : '引擎状态暂时无法确认。退出会关闭本软件启动的 OBS 并停止其输出。',
          buttons: ['返回导播', '停止输出并退出'], defaultId: 0, cancelId: 0,
        });
        if (answer.response !== 1) return;
      }
      exitApproved = true;
      app.quit();
    });
  });
  mainWindow.on('closed', () => {
    mainWindow = undefined;
    void remoteEngine.stop();
    backgroundKeys.disable();
    void previewOperation(() => programWindow.close()).catch(error => log(error.message));
    const projectors = [...nativePreviewSources.values()];
    nativePositionRequests.clear();
    nativePreviewSources.clear();
    void previewOperation(async () => { for (const projector of projectors) await closeProjector(projector); });
  });
  const menu = Menu.buildFromTemplate([
    { label: '导播', submenu: [
      { label: '在浏览器打开控制台', click: () => openExternal(rendererOrigin) },
      { label: '打开输出画面', click: () => openExternal(`${serviceOrigin}/overlay`) },
      { type: 'separator' }, { role: 'quit', label: '退出' },
    ] },
    { label: '视图', submenu: [
      { role: 'reload', label: '刷新' }, { role: 'togglefullscreen', label: '全屏' },
      ...(dev ? [{ role: 'toggleDevTools', label: '开发者工具' }] : []),
    ] },
    { label: '帮助', submenu: [
      { label: `观澜 ${app.getVersion()} · 使用指南与快捷键`, click: () => mainWindow.webContents.executeJavaScript("location.hash='help'") },
      { label: '显示模式说明', click: () => dialog.showMessageBox(mainWindow,{type:'info',title:'节目与预监显示',message:'节目使用 OBS 原生投影；普通监视使用每秒快照。',detail:'原生动态预监在制作台镜头设置中启用。HUD 排版示意用于检查文字布局。'}) },
      { label: '打开启动日志', click: () => shell.openPath(logPath).catch((error) => log(error.message)) },
      { label: '打开赛事数据目录', click: () => shell.openPath(process.env.RIFTCAST_DATA_DIR || path.join(projectRoot, 'data')).catch((error) => log(error.message)) },
      { label: 'Riot 接口文档', click: () => openExternal('https://developer.riotgames.com/docs/lol') },
      { label: 'OBS 开源许可与来源', click: () => shell.openPath(path.join(projectRoot, 'THIRD_PARTY_OBS.md')).catch((error) => log(error.message)) },
    ] },
  ]);
  Menu.setApplicationMenu(menu);
  mainWindow.loadURL(rendererOrigin).catch((error) => log(`界面载入失败: ${error.message}`));
}

const locked = app.requestSingleInstanceLock();
if (!locked) app.quit();
else {
  app.on('second-instance', () => {
    if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); }
  });
  app.on('before-quit', (event) => {
    if (!exitApproved && ownsService && mainWindow && !mainWindow.isDestroyed()) {
      event.preventDefault();
      mainWindow.close();
      return;
    }
    quitting = true;
    desktopUpdater?.cancel();
    backgroundKeys.disable();
    if (ownsService && serviceProcess && serviceProcess.exitCode === null) {
      event.preventDefault();
      if (stoppingService) return;
      stoppingService = true;
      stopOwnedService().finally(() => { ownsService = false; app.quit(); });
    }
  });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(async () => {
    app.setAppUserModelId('cn.riftcast.director');
    const logDir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    logPath = path.join(logDir, 'director.log');
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > 3 * 1024 * 1024) {
      fs.copyFileSync(logPath, `${logPath}.previous`);
      fs.writeFileSync(logPath, '', 'utf8');
    }
    try {
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 需要是 1 至 65535 的整数。');
      if (!dev && !fs.existsSync(path.join(projectRoot, 'dist', 'index.html'))) {
        throw new Error(app.isPackaged ? 'Release 程序文件不完整，请重新安装观澜。' : '缺少已构建的界面，请先在项目目录运行 npm run build。');
      }
      if (app.isPackaged) {
        const prepared = require('./release-runtime.cjs').prepareReleaseRuntime({
          resourcesRoot: process.resourcesPath, userData: app.getPath('userData'),
          dataDir: process.env.RIFTCAST_DATA_DIR, runtimeRoot: process.env.RIFTCAST_OBS_RUNTIME_DIR,
          importFrom: process.env.RIFTCAST_IMPORT_FROM, onProgress: log,
        });
        process.env.RIFTCAST_DATA_DIR = prepared.dataDir;
        process.env.RIFTCAST_OBS_RUNTIME_DIR = prepared.runtimeRoot;
        log(`Release ${app.getVersion()} · 已使用独立的赛事数据与内置引擎目录。`);
      }
      await require('../scripts/ensure-obs.cjs').ensureObs({ onProgress: log });
      await ensureService();
      createWindow();
    } catch (error) {
      log(`启动失败: ${error.message}`);
      dialog.showErrorBox('观澜启动失败', `${error.message}\n\n日志位置：${logPath}`);
      app.quit();
    }
  }).catch((error) => { dialog.showErrorBox('观澜启动失败', redact(error.message)); app.quit(); });
}
