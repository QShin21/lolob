const path = require('node:path');

/**
 * Hidden window that runs the call engine of the remote collaboration.
 * It lives in its own session, so its microphone and capture rights never reach the workbench.
 */
function createRemoteEngine({ BrowserWindow, session, desktopCapturer, serviceOrigin, returnWindow, exclusive, log, platform = process.platform }) {
  let window, wantedUrl, reload, captureId, watch;
  const engineUrl = value => {
    try { const url = new URL(value); return url.origin === serviceOrigin && url.pathname === '/remote-engine.html' ? url : null; } catch { return null; }
  };
  const own = (contents, frame) => !!window && !window.isDestroyed() && contents === window.webContents && (!frame || frame === contents.mainFrame) && !!engineUrl(contents.getURL());

  async function findSource(kind) {
    if (kind === 'program') {
      const opened = await exclusive(() => returnWindow.open());
      if (!opened.open || !returnWindow.hwnd) throw new Error('没有找到节目画面窗口');
      const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } });
      const source = sources.find(item => item.id.startsWith(`window:${returnWindow.hwnd}:`));
      if (!source) throw new Error('没有找到节目画面窗口');
      return source.id;
    }
    const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } });
    // The client shares the first words of the title, so the in-game window is matched exactly first.
    const source = sources.find(item => /^League of Legends \(TM\) Client$/i.test(item.name));
    if (!source) throw new Error('没有找到比赛窗口，请先进入对局');
    return source.id;
  }
  /** A minimised projector stops producing frames; bring it back behind the other windows. */
  function keepVisible() {
    clearInterval(watch);
    watch = setInterval(() => {
      void exclusive(async () => {
        if (!returnWindow.owned) return;
        const status = await returnWindow.status();
        if (status.open && status.minimized) await returnWindow.open();
      }).catch(() => {});
    }, 5000);
    watch.unref?.();
  }

  function register(ipcMain) {
    ipcMain.handle('riftcast-engine:prepare', async (event, kind) => {
      if (!own(event.sender, event.senderFrame) || !['program', 'game'].includes(kind)) throw new Error('返送画面请求无效');
      if (platform !== 'win32') return { ok: false, detail: '返送窗口画面需要 Windows 桌面版' };
      try {
        captureId = { id: await findSource(kind), at: Date.now() };
        if (kind === 'program') keepVisible(); else { clearInterval(watch); await exclusive(() => returnWindow.close()); }
        // getDisplayMedia needs a recent user action; nobody can click a hidden window.
        await event.sender.executeJavaScript('0', true);
        return { ok: true };
      } catch (error) { log(`远端返送画面：${error.message}`); return { ok: false, detail: error.message }; }
    });
    ipcMain.handle('riftcast-engine:release', async event => {
      if (!own(event.sender, event.senderFrame)) return;
      captureId = undefined; clearInterval(watch); await exclusive(() => returnWindow.close());
    });
  }

  function create() {
    const isolated = session.fromPartition('riftcast-remote-engine');
    const allowed = ['media', 'display-capture', 'speaker-selection'];
    isolated.setPermissionCheckHandler((contents, permission) => own(contents) && allowed.includes(permission));
    isolated.setPermissionRequestHandler((contents, permission, callback, details) => {
      const camera = permission === 'media' && details.mediaTypes?.includes('video');
      callback(own(contents) && details.isMainFrame !== false && allowed.includes(permission) && !camera);
    });
    isolated.setDisplayMediaRequestHandler(async (request, callback) => {
      const selected = captureId; captureId = undefined;
      if (!selected || Date.now() - selected.at > 10000 || !own(window?.webContents, request.frame)) { callback(null); return; }
      const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } }).catch(() => []);
      const video = sources.find(item => item.id === selected.id);
      callback(video ? { video, ...(request.audioRequested ? { audio: 'loopback' } : {}) } : null);
    });
    window = new BrowserWindow({
      width: 480, height: 320, show: false, title: '观澜通话引擎', skipTaskbar: true,
      webPreferences: { session: isolated, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', preload: path.join(__dirname, 'remote-engine-preload.cjs') },
    });
    const current = window;
    current.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    current.webContents.on('will-navigate', (event, url) => { if (!engineUrl(url)) event.preventDefault(); });
    const again = reason => {
      if (window !== current || !wantedUrl) return;
      log(`通话引擎${reason}，正在重新启动。`); clearTimeout(reload);
      reload = setTimeout(() => { if (window === current && wantedUrl && !current.isDestroyed()) current.loadURL(wantedUrl).catch(() => {}); }, 1500);
    };
    current.webContents.on('render-process-gone', () => again('意外退出'));
    current.webContents.on('did-fail-load', (_event, code, _text, _url, main) => { if (main && code !== -3) again('载入失败'); });
    current.on('closed', () => { if (window === current) window = undefined; });
    current.loadURL(wantedUrl).catch(() => {});
  }
  function set(active, url) {
    if (!active) { stop(); return; }
    if (!engineUrl(url)) return;
    const changed = wantedUrl !== url; wantedUrl = url;
    if (!window || window.isDestroyed()) create();
    else if (changed) window.loadURL(url).catch(() => {});
  }
  function stop() {
    wantedUrl = undefined; captureId = undefined; clearTimeout(reload); clearInterval(watch);
    const current = window; window = undefined;
    if (current && !current.isDestroyed()) current.destroy();
    return exclusive(() => returnWindow.close()).catch(() => {});
  }
  return { register, set, stop, get running() { return !!window; } };
}
module.exports = { createRemoteEngine };
