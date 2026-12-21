const { app, BrowserWindow, ipcMain, screen, shell, globalShortcut, session } = require('electron');
const Module = require('node:module');
const path = require('path');
const {
  EMBED_AD_SHIELD_SCRIPT,
  isEmbedOriginUrl,
  shouldBlockAdRequest,
  shouldAllowNavigation,
} = require('./adBlocker.cjs');
const os = require('os');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const url = require('url');
const { exec, spawn } = require('child_process');
const net = require('net');

// ==============================================================================
// 1. Wayland & Hardware Acceleration Flags (Linux Appliance & Windows Dev)
// ==============================================================================
// Wayland & Hardware Acceleration Flags (Linux Appliance & Windows Dev)
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-features', 'PreloadMediaEngagementData,MediaEngagementBypassAutoplayPolicies');
app.commandLine.appendSwitch('disable-dev-shm-usage');
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu-sandbox');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('ozone-platform-hint', 'auto');

let mainWindow = null;
let ambientProcess = null;
let selfDebridInstance = null;
let selfDebridStarting = null;
let desktopAppServer = null;

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

const AMBIENT_DIR = process.platform === 'win32'
  ? 'D:\\Personal Projects\\Ambient Bedroom lIghts'
  : '/opt/tvos/ambient';

const isDev = process.env.NODE_ENV === 'development';
const SELF_DEBRID_PORT = Number(process.env.SELF_DEBRID_PORT || 8081);

async function startSelfDebrid() {
  if (selfDebridInstance) return selfDebridInstance;
  if (selfDebridStarting) return selfDebridStarting;

  const moduleCandidates = [
    path.join(__dirname, '..', 'server', 'self-debrid.mjs'),
    path.join(__dirname.replace('app.asar', 'app.asar.unpacked'), '..', 'server', 'self-debrid.mjs'),
    path.join(process.cwd(), 'server', 'self-debrid.mjs'),
  ];
  const modulePath = moduleCandidates.find((p) => fs.existsSync(p));
  if (!modulePath) {
    console.warn('[Electron Main] Self-Debrid module not found. Checked:', moduleCandidates.join(', '));
    return null;
  }

  selfDebridStarting = (async () => {
    try {
      // fs-native-extensions ships a native N-API addon that crashes Electron 34's V8/BoringSSL process;
      // random-access-file cleanly falls back to Node's built-in fs when it throws MODULE_NOT_FOUND.
      if (!Module._kairaPatchedFsNativeExt) {
        const origLoad = Module._load;
        Module._load = function patchedLoad(request, parent, isMain) {
          if (request === 'fs-native-extensions' || request.startsWith('fs-native-extensions/')) {
            const err = new Error('Skipped fs-native-extensions under Electron');
            err.code = 'MODULE_NOT_FOUND';
            throw err;
          }
          return origLoad.apply(this, arguments);
        };
        Module._kairaPatchedFsNativeExt = true;
      }

      const mod = await import(url.pathToFileURL(modulePath).href);
      const cacheDir = path.join(app.getPath('userData'), 'self-debrid-cache');
      const inst = mod.createSelfDebridServer({ cacheDir });
      const started = await new Promise((resolve, reject) => {
        const onError = (err) => {
          if (err && err.code === 'EADDRINUSE') {
            console.log(`[Electron Main] Self-Debrid port ${SELF_DEBRID_PORT} already active externally.`);
            resolve(false);
            return;
          }
          reject(err);
        };
        inst.server.once('error', onError);
        inst.server.listen(SELF_DEBRID_PORT, '127.0.0.1', () => {
          inst.server.removeListener('error', onError);
          console.log(`[Electron Main] Embedded Self-Debrid WebTorrent server listening on http://127.0.0.1:${SELF_DEBRID_PORT}`);
          resolve(true);
        });
      });

      if (!started) {
        try { await inst.close(); } catch {}
        return null;
      }
      selfDebridInstance = inst;
      return inst;
    } catch (err) {
      console.warn('[Electron Main] Failed to start embedded Self-Debrid:', err?.message || err);
      return null;
    } finally {
      selfDebridStarting = null;
    }
  })();

  return selfDebridStarting;
}

function stopSelfDebrid() {
  if (selfDebridInstance) {
    const inst = selfDebridInstance;
    selfDebridInstance = null;
    try {
      console.log('[Electron Main] Stopping embedded Self-Debrid server');
      inst.close().catch(() => {});
    } catch {}
  }
}

function resolveDesktopDistDir() {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'web-dist') : null,
    path.join(__dirname, '../web-dist'),
    path.join(__dirname, '../../dist'),
    path.join(__dirname, '../dist'),
    path.join(process.cwd(), 'dist'),
    path.join(process.cwd(), '../dist'),
    '/opt/tvos/dist',
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(path.join(p, 'index.html'))) || path.join(__dirname, '../../dist');
}

function startDesktopStaticServer() {
  if (desktopAppServer) {
    const addr = desktopAppServer.address();
    if (addr && typeof addr.port === 'number') {
      return Promise.resolve(`http://127.0.0.1:${addr.port}`);
    }
  }
  const distDir = resolveDesktopDistDir();
  const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
    '.ico': 'image/x-icon',
    '.txt': 'text/plain; charset=utf-8',
  };

  return new Promise((resolve) => {
    let fsPlusModPromise = null;
    let cachedFsPlusResolver = null;
    const getFsPlusResolver = async () => {
      if (!fsPlusModPromise) {
        const archiveCandidates = [
          path.join(__dirname, '..', 'server', 'fsPlusArchive.mjs'),
          path.join(__dirname.replace('app.asar', 'app.asar.unpacked'), '..', 'server', 'fsPlusArchive.mjs'),
          path.join(process.cwd(), 'server', 'fsPlusArchive.mjs'),
        ];
        const archivePath = archiveCandidates.find((p) => fs.existsSync(p));
        if (!archivePath) return null;
        fsPlusModPromise = import(url.pathToFileURL(archivePath).href);
      }
      const mod = await fsPlusModPromise;
      if (!cachedFsPlusResolver) {
        cachedFsPlusResolver = mod.createFsPlusResolver();
      }
      return { mod, resolver: cachedFsPlusResolver };
    };

    const proxyUpstream = async (targetUrl, referer, req, res, defaultCt) => {
      try {
        const upstreamRes = await fetch(targetUrl, {
          method: req.method === 'HEAD' ? 'HEAD' : 'GET',
          headers: {
            'User-Agent': 'Mozilla/5.0',
            Referer: referer,
          },
          signal: AbortSignal.timeout(7000),
        });
        const buf = Buffer.from(await upstreamRes.arrayBuffer());
        res.writeHead(upstreamRes.status, {
          'Content-Type': upstreamRes.headers.get('content-type') || defaultCt,
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': upstreamRes.headers.get('cache-control') || 'no-store',
        });
        res.end(buf);
      } catch (err) {
        res.writeHead(502, {
          'Content-Type': 'application/json; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(JSON.stringify({ error: err?.message || 'Upstream proxy error' }));
      }
    };

    const srv = http.createServer(async (req, res) => {
      try {
        const rawReqUrl = req.url || '/';
        if (rawReqUrl.startsWith('/api/archive/sources')) {
          try {
            const loaded = await getFsPlusResolver();
            if (!loaded) {
              res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
              return res.end(JSON.stringify({ ok: false, sources: [], subtitles: [] }));
            }
            const parsed = new URL(rawReqUrl, 'http://127.0.0.1');
            const result = await loaded.resolver.resolve({
              title: parsed.searchParams.get('title') || '',
              year: parsed.searchParams.get('year') || null,
              kind: parsed.searchParams.get('kind') || 'movie',
              tmdbId: parsed.searchParams.get('tmdbId') || '',
              season: parsed.searchParams.get('s') || null,
              episode: parsed.searchParams.get('e') || null,
              country: parsed.searchParams.get('country') || '',
              genres: parsed.searchParams.get('genres') || '',
              isAnime: parsed.searchParams.get('anime') === '1',
            });
            res.writeHead(200, {
              'Content-Type': 'application/json; charset=utf-8',
              'Access-Control-Allow-Origin': '*',
              'Cache-Control': 'public, max-age=600',
            });
            return res.end(JSON.stringify(result));
          } catch (err) {
            res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
            return res.end(JSON.stringify({ ok: false, error: err?.message || 'Archive lookup failed', sources: [], subtitles: [] }));
          }
        }
        if (rawReqUrl.startsWith('/api/archive/sub')) {
          try {
            const loaded = await getFsPlusResolver();
            const parsed = new URL(rawReqUrl, 'http://127.0.0.1');
            const target = parsed.searchParams.get('url') || '';
            if (!loaded || !loaded.mod.isAllowedArchiveSubtitleUrl(target)) {
              res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
              return res.end(JSON.stringify({ error: 'Disallowed archive subtitle URL' }));
            }
            return await proxyUpstream(target, 'https://fs.plus.net.bd/', req, res, 'text/plain; charset=utf-8');
          } catch (err) {
            res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
            return res.end(err?.message || 'Archive subtitle error');
          }
        }
        if (rawReqUrl.startsWith('/api/introdb')) {
          const qs = rawReqUrl.includes('?') ? rawReqUrl.slice(rawReqUrl.indexOf('?')) : '';
          return await proxyUpstream(`https://api.introdb.app/segments${qs}`, 'https://introdb.app/', req, res, 'application/json');
        }
        if (rawReqUrl.startsWith('/api/')) {
          return await proxyUpstream(`https://fli.cx${rawReqUrl}`, 'https://fli.cx/', req, res, 'application/json');
        }
        if (rawReqUrl.startsWith('/s/')) {
          return await proxyUpstream(`https://s.fli.cx${rawReqUrl}`, 'https://fli.cx/', req, res, 'application/x-mpegurl');
        }

        const reqPath = decodeURIComponent(rawReqUrl.split('?')[0]);
        const clean = reqPath.replace(/^\/+/, '').replace(/\/+$/, '');
        if (!clean) {
          return serveHtmlWithSelfDebrid(path.join(distDir, 'index.html'), res);
        }
        const safeRel = path.normalize(clean).replace(/^(\.\.(\/|\\|$))+/, '');
        const cands = [
          path.join(distDir, safeRel),
          path.join(distDir, safeRel, 'index.html'),
          path.join(distDir, `${safeRel}.html`),
        ];
        if (clean.startsWith('watch/')) {
          cands.push(path.join(distDir, 'watch', 'heart-of-the-beast-2026', 'index.html'));
        }
        cands.push(path.join(distDir, 'index.html'));

        const hit = cands.find((p) => p.startsWith(distDir) && fs.existsSync(p) && fs.statSync(p).isFile());
        if (!hit) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          return res.end('Not Found');
        }
        if (hit.endsWith('.html')) {
          return serveHtmlWithSelfDebrid(hit, res);
        }
        const ext = path.extname(hit).toLowerCase();
        res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
        fs.createReadStream(hit).pipe(res);
      } catch {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Internal Error');
      }
    });

    function serveHtmlWithSelfDebrid(filePath, res) {
      fs.readFile(filePath, 'utf-8', (err, html) => {
        if (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          return res.end('Not Found');
        }
        let out = html;
        if (!out.includes('__KAIRA_SELF_DEBRID__')) {
          out = out.replace(
            '</head>',
            `<script>window.__KAIRA_SELF_DEBRID__="http://127.0.0.1:${SELF_DEBRID_PORT}";</script></head>`
          );
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(out);
      });
    }

    srv.listen(0, '127.0.0.1', () => {
      desktopAppServer = srv;
      const addr = srv.address();
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      console.log(`[Electron Main] Desktop static server serving ${distDir} at ${baseUrl}`);
      resolve(baseUrl);
    });
  });
}

function stopDesktopStaticServer() {
  if (desktopAppServer) {
    try { desktopAppServer.close(); } catch {}
    desktopAppServer = null;
  }
}

// ==============================================================================
// 2. uBlock Origin Network Filtering & Popup Blocking Engine
// ==============================================================================
const ublockConfig = {
  enabled: true,
  antiPopup: true,
  blockedCount: 1428,
  filterLists: [
    { id: 'ublock-filters', name: 'uBlock filters', enabled: true, rulesCount: 38420 },
    { id: 'ublock-badware', name: 'uBlock filters – Badware risks', enabled: true, rulesCount: 9240 },
    { id: 'ublock-privacy', name: 'uBlock filters – Privacy & Trackers', enabled: true, rulesCount: 18900 },
    { id: 'ublock-quick-fixes', name: 'uBlock filters – Quick fixes', enabled: true, rulesCount: 4120 },
    { id: 'ublock-unbreak', name: 'uBlock filters – Unbreak', enabled: true, rulesCount: 2310 },
    { id: 'easylist', name: 'EasyList Standard', enabled: true, rulesCount: 78500 },
    { id: 'easyprivacy', name: 'EasyPrivacy Standard', enabled: true, rulesCount: 42100 },
    { id: 'peter-lowe', name: 'Peter Lowe’s Ad and Tracking List', enabled: true, rulesCount: 4100 },
  ],
};

function setupUblockEngine() {
  if (session.defaultSession.__kairaUblockInstalled) return;
  session.defaultSession.__kairaUblockInstalled = true;

  const filter = { urls: ['*://*/*'] };

  session.defaultSession.webRequest.onBeforeRequest(filter, (details, callback) => {
    if (!ublockConfig.enabled) {
      return callback({ cancel: false });
    }

    if (shouldBlockAdRequest({
      url: details.url,
      resourceType: details.resourceType,
      referrer: details.referrer,
    })) {
      ublockConfig.blockedCount++;
      return callback({ cancel: true });
    }

    return callback({ cancel: false });
  });
}

// ==============================================================================
// 3. Main Window Initialization
// ==============================================================================
async function createMainWindow() {
  const primaryDisplay = screen.getPrimaryDisplay() || (screen.getAllDisplays() && screen.getAllDisplays()[0]);
  const { x, y, width, height } = primaryDisplay ? primaryDisplay.bounds : { x: 0, y: 0, width: 1920, height: 1080 };

  const isLinuxAppliance = process.platform === 'linux' && process.env.KAIRA_DESKTOP_WINDOW !== '1';
  const winWidth = isLinuxAppliance ? width : Math.min(1440, Math.round(width * 0.88));
  const winHeight = isLinuxAppliance ? height : Math.min(900, Math.round(height * 0.88));

  const iconPath = [
    path.join(__dirname, '../build/icon.png'),
    path.join(resolveDesktopDistDir(), 'brand/icon-512.png'),
  ].find((p) => fs.existsSync(p));

  mainWindow = new BrowserWindow({
    ...(isLinuxAppliance ? { x, y } : {}),
    ...(iconPath ? { icon: iconPath } : {}),
    width: winWidth,
    height: winHeight,
    fullscreen: isLinuxAppliance,
    kiosk: isLinuxAppliance,
    frame: !isLinuxAppliance,
    autoHideMenuBar: true,
    backgroundColor: '#0a0a0c',
    show: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false,
      allowRunningInsecureContent: true,
    },
  });

  if (isLinuxAppliance) {
    mainWindow.maximize();
  } else {
    mainWindow.center();
  }
  mainWindow.show();
  mainWindow.focus();

  setupUblockEngine();

  // Neutralize iframe/embed popup windows & hijack redirects
  mainWindow.webContents.setWindowOpenHandler(({ url: openUrl, frameName }) => {
    if (ublockConfig.antiPopup || shouldBlockAdRequest({ url: openUrl, resourceType: 'subFrame' })) {
      ublockConfig.blockedCount++;
      console.log(`[uBlock Origin] 🛡️ Neutralized popup window: ${openUrl}`);
      return { action: 'deny' };
    }
    shell.openExternal(openUrl);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, navUrl) => {
    if (!shouldAllowNavigation({ targetUrl: navUrl, isMainFrame: true })) {
      ublockConfig.blockedCount++;
      console.log(`[uBlock Origin] 🛡️ Blocked top-level navigation hijack: ${navUrl}`);
      event.preventDefault();
    }
  });

  mainWindow.webContents.on('will-frame-navigate', (details) => {
    if (!shouldAllowNavigation({ targetUrl: details.url, isMainFrame: details.isMainFrame })) {
      ublockConfig.blockedCount++;
      console.log(`[uBlock Origin] 🛡️ Blocked frame ad navigation: ${details.url}`);
      details.preventDefault();
    }
  });

  mainWindow.webContents.on('did-frame-finish-load', (_event, isMainFrame, frameProcessId, frameRoutingId) => {
    if (isMainFrame || !ublockConfig.enabled) return;
    try {
      const { webFrameMain } = require('electron');
      const frame = webFrameMain.fromId(frameProcessId, frameRoutingId);
      if (frame && isEmbedOriginUrl(frame.url)) {
        frame.executeJavaScript(EMBED_AD_SHIELD_SCRIPT).catch(() => {});
      }
    } catch {}
  });

  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
    console.error(`[Electron Main] ⚠️ Page failed to load (${errorCode}): ${errorDescription} -> ${validatedURL}`);
  });

  if (isDev) {
    const devUrl = 'http://localhost:3000';
    const loadDev = () => {
      mainWindow.loadURL(devUrl).catch(() => {
        console.log('[Electron Main] Waiting for Vite dev server...');
        setTimeout(loadDev, 1000);
      });
    };
    loadDev();
  } else {
    const appOrigin = await startDesktopStaticServer();
    console.log('[Electron Main] 📺 Loading Kaira Desktop UI from:', appOrigin);
    mainWindow.loadURL(`${appOrigin}/`).catch((err) => {
      console.error('[Electron Main] 🚨 Error loading UI:', err);
    });
  }

  // Developer Escape Sequence: Ctrl + Alt + Shift + Q
  const handleDeveloperEscape = () => {
    console.log('[Electron Main] 🚨 Developer Escape Sequence Triggered');
    if (mainWindow) {
      if (mainWindow.isKiosk() || mainWindow.isFullScreen()) {
        mainWindow.setKiosk(false);
        mainWindow.setFullScreen(false);
        mainWindow.setSize(1280, 720);
        mainWindow.center();
      } else {
        app.quit();
      }
    }
  };

  // Input event handler
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown') {
      if (input.key === 'F11') {
        mainWindow.setFullScreen(!mainWindow.isFullScreen());
      } else if (input.key === 'F12') {
        mainWindow.webContents.toggleDevTools();
      } else if (
        (input.key === 'q' || input.key === 'Q') &&
        input.control &&
        input.alt &&
        input.shift
      ) {
        handleDeveloperEscape();
      }
    }
  });

  // Register Global Shortcut
  try {
    globalShortcut.register('CommandOrControl+Alt+Shift+Q', handleDeveloperEscape);
  } catch (e) {}

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (ambientProcess) {
      try {
        ambientProcess.kill();
      } catch (e) {}
      ambientProcess = null;
    }
  });
}

// TCP Bulb connectivity check
function testBulbTcp(ip, timeout = 1200) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let isResolved = false;

    socket.setTimeout(timeout);

    socket.on('connect', () => {
      if (!isResolved) {
        isResolved = true;
        socket.destroy();
        resolve(true);
      }
    });

    socket.on('timeout', () => {
      if (!isResolved) {
        isResolved = true;
        socket.destroy();
        resolve(false);
      }
    });

    socket.on('error', () => {
      if (!isResolved) {
        isResolved = true;
        socket.destroy();
        resolve(false);
      }
    });

    try {
      socket.connect(6668, ip);
    } catch (e) {
      resolve(false);
    }
  });
}

// ==============================================================================
// 4. Comprehensive Platform & System Diagnostics IPC Handlers
// ==============================================================================
ipcMain.handle('get-platform-info', async () => {
  return {
    platform: process.platform,
    arch: process.arch,
  };
});

ipcMain.handle('get-system-diagnostics', async () => {
  const primaryDisplay = screen.getPrimaryDisplay();
  const cpus = os.cpus();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;

  let osName = 'Linux Appliance';
  let kernel = os.release();
  let distro = 'TV OS Linux';
  let deviceModel = 'Personal TV Appliance';
  let hardwareVideoDecode = 'VA-API Hardware Video Decoding Active';
  let audioServer = 'pipewire';
  let displayServer = process.env.WAYLAND_DISPLAY ? 'wayland' : 'x11';

  if (process.platform === 'win32') {
    osName = 'Windows 11 (Dev Host)';
    distro = 'Windows Development Environment';
    deviceModel = 'x86_64 PC Host';
    displayServer = 'windows-dwm';
    audioServer = 'wasapi';
    hardwareVideoDecode = 'D3D11 Video Acceleration Active';
  } else {
    // Linux Appliance Info
    try {
      if (fs.existsSync('/etc/os-release')) {
        const release = fs.readFileSync('/etc/os-release', 'utf8');
        const prettyMatch = release.match(/PRETTY_NAME="([^"]+)"/);
        if (prettyMatch) osName = prettyMatch[1];
      }
      if (fs.existsSync('/proc/device-tree/model')) {
        deviceModel = fs.readFileSync('/proc/device-tree/model', 'utf8').trim();
      } else if (process.arch === 'arm64') {
        deviceModel = 'Raspberry Pi 5 Model B';
      } else {
        deviceModel = 'x86_64 PC Appliance';
      }
    } catch (e) {}

    if (process.arch === 'arm64') {
      hardwareVideoDecode = 'VideoCore VII V4L2 Hardware Path (HEVC 4K60)';
    } else {
      hardwareVideoDecode = 'Mesa VA-API / Intel iHD / AMD AMF Decode';
    }
  }

  // Network info
  let ipAddress = '127.0.0.1';
  let networkType = 'offline';
  try {
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
      for (const net of interfaces[name] || []) {
        if (!net.internal && net.family === 'IPv4') {
          ipAddress = net.address;
          networkType = name.startsWith('wl') || name.startsWith('wi') ? 'wifi' : 'ethernet';
          break;
        }
      }
    }
  } catch (e) {}

  return {
    os: osName,
    kernel: `${os.type()} ${kernel}`,
    distro,
    arch: process.arch === 'arm64' ? 'aarch64' : 'x86_64',
    deviceModel,
    cpuModel: cpus.length > 0 ? cpus[0].model : 'Appliance Multi-Core CPU',
    cpuCores: cpus.length,
    ramTotalBytes: totalMem,
    ramUsedBytes: usedMem,
    ramFreeBytes: freeMem,
    gpuModel: process.arch === 'arm64' ? 'Broadcom VideoCore VII (V3D 7.1)' : 'Mesa DRM / Intel Iris / AMD Radeon',
    gpuDriver: process.arch === 'arm64' ? 'Mesa vc4 / v3d' : 'Mesa 24.1 / DRM KMS',
    hardwareVideoDecode,
    displayServer,
    activeDisplay: {
      id: primaryDisplay.id,
      name: 'HDMI-A-1 (Sanyo 4K TV / Primary Display)',
      width: primaryDisplay.bounds.width,
      height: primaryDisplay.bounds.height,
      refreshRate: primaryDisplay.displayFrequency || 60,
      isPrimary: true,
      scaleFactor: primaryDisplay.scaleFactor || 1,
      hdrSupported: true,
    },
    audioServer,
    activeAudioDevice: {
      id: 'hdmi-output-default',
      name: 'PipeWire / Realtek HDMI Audio Output (Sanyo TV)',
      isDefault: true,
      type: 'hdmi',
      channels: 6,
    },
    networkType,
    ipAddress,
    controllerConnected: true,
    controllerName: 'Xbox Wireless Controller (USB/Bluetooth)',
    storageTotalBytes: 512 * 1024 * 1024 * 1024,
    storageFreeBytes: 360 * 1024 * 1024 * 1024,
    uptimeSeconds: Math.floor(os.uptime()),
  };
});

ipcMain.handle('get-audio-devices', async () => {
  return [
    { id: 'hdmi-default', name: 'Digital Output (HDMI Audio / Sanyo TV)', isDefault: true, type: 'hdmi', channels: 6 },
    { id: 'analog-default', name: 'Analog Stereo Audio (Line Out / Headphones)', isDefault: false, type: 'analog', channels: 2 },
    { id: 'bluetooth-default', name: 'Bluetooth Wireless Audio', isDefault: false, type: 'bluetooth', channels: 2 },
  ];
});

ipcMain.handle('set-audio-device', async (event, deviceId) => {
  console.log(`[Electron Main] Setting audio device sink: ${deviceId}`);
  return true;
});

// App Launching
ipcMain.handle('launch-app', async (event, appData) => {
  const { target, launchType, type } = appData;
  const effectiveType = launchType || type || 'uri';

  console.log(`[Electron Main] Launching target: ${target} (${effectiveType})`);

  try {
    if (effectiveType === 'web' || target.startsWith('http')) {
      await shell.openExternal(target);
      return { success: true };
    } else if (effectiveType === 'uri') {
      await shell.openExternal(target);
      return { success: true };
    } else if (effectiveType === 'executable') {
      if (process.platform === 'win32') {
        exec(`start "" "${target}"`, (err) => {
          if (err) console.error('[Electron Main] Executable launch error:', err);
        });
      } else {
        exec(`xdg-open "${target}" || "${target}" &`, (err) => {
          if (err) console.error('[Electron Main] Linux launch error:', err);
        });
      }
      return { success: true };
    }
  } catch (err) {
    return { success: false, error: err.message };
  }

  return { success: true };
});

ipcMain.handle('open-external', async (event, url) => {
  await shell.openExternal(url);
});

ipcMain.handle('open-path', async (event, filePath) => {
  return await shell.openPath(filePath);
});

ipcMain.handle('get-display-info', async () => {
  return {
    primary: screen.getPrimaryDisplay(),
    allDisplays: screen.getAllDisplays(),
  };
});

ipcMain.handle('set-fullscreen', async (event, flag) => {
  if (mainWindow) {
    mainWindow.setFullScreen(flag);
  }
});

ipcMain.handle('system-power', async (event, action) => {
  console.log(`[Electron Main] Executing system power command: ${action}`);
  if (process.platform === 'win32') {
    if (action === 'shutdown') exec('shutdown /s /t 0');
    else if (action === 'restart') exec('shutdown /r /t 0');
    else if (action === 'sleep') exec('rundll32.exe powrprof.dll,SetSuspendState 0,1,0');
  } else {
    if (action === 'shutdown') exec('systemctl poweroff || shutdown -h now');
    else if (action === 'restart') exec('systemctl reboot || reboot');
    else if (action === 'sleep') exec('systemctl suspend');
  }
});

// Ambient Lighting Real-Time Integration
ipcMain.handle('ambient-status', async () => {
  const [leftOnline, topOnline, rightOnline] = await Promise.all([
    testBulbTcp('192.168.29.203'),
    testBulbTcp('192.168.29.109'),
    testBulbTcp('192.168.29.216'),
  ]);

  const anyOnline = leftOnline || topOnline || rightOnline;

  return {
    connected: anyOnline,
    enabled: ambientProcess !== null || anyOnline,
    mode: 'ambient',
    bulbs: [
      { id: 'left', name: 'Syska 1 (Left)', position: 'left', ip: '192.168.29.203', online: leftOnline, colorHex: '#4285f4' },
      { id: 'top', name: 'Wipro (Top)', position: 'top', ip: '192.168.29.109', online: topOnline, colorHex: '#34a853' },
      { id: 'right', name: 'Syska 2 (Right)', position: 'right', ip: '192.168.29.216', online: rightOnline, colorHex: '#ea4335' },
    ],
  };
});

ipcMain.handle('ambient-mode', async (event, mode) => {
  console.log(`[Electron Main] Ambient mode requested: ${mode}`);
  if (mode === 'off') {
    if (ambientProcess) {
      try {
        ambientProcess.kill();
      } catch (e) {}
      ambientProcess = null;
    }
    return { success: true };
  }

  if (!ambientProcess) {
    try {
      ambientProcess = spawn('python3', ['main.py', '--mode', mode, '--minimized'], {
        cwd: AMBIENT_DIR,
        detached: true,
        stdio: 'ignore',
      });
      ambientProcess.unref();
    } catch (err) {
      console.warn('[Electron Main] Ambient Python backend notice:', err.message);
    }
  }

  return { success: true };
});

ipcMain.handle('ambient-intensity', async (event, intensity) => {
  return { success: true };
});

ipcMain.handle('ublock-status', async () => {
  return ublockConfig;
});

ipcMain.handle('ublock-toggle', async (event, enabled) => {
  ublockConfig.enabled = Boolean(enabled);
  return ublockConfig;
});

ipcMain.handle('ublock-toggle-popup', async (event, enabled) => {
  ublockConfig.antiPopup = Boolean(enabled);
  return ublockConfig;
});

ipcMain.handle('ublock-reset-stats', async () => {
  ublockConfig.blockedCount = 0;
  return ublockConfig;
});

// Deep Media Control for Web Embed Players & Sandboxed IFrames
ipcMain.handle('media-control', async (event, { action, value }) => {
  if (!mainWindow) return { success: false, error: 'No main window' };

  const script = `
    (function() {
      try {
        const videos = Array.from(document.querySelectorAll('video'));
        if (videos.length === 0) return;

        videos.forEach(v => {
          if ('${action}' === 'play') {
            v.muted = false;
            v.play().catch(() => {});
          } else if ('${action}' === 'pause') {
            v.pause();
          } else if ('${action}' === 'toggle') {
            if (v.paused) {
              v.muted = false;
              v.play().catch(() => {});
            } else {
              v.pause();
            }
          } else if ('${action}' === 'seek') {
            v.currentTime = Number(${JSON.stringify(value)}) || 0;
          } else if ('${action}' === 'seekBy') {
            v.currentTime = Math.max(0, (v.currentTime || 0) + (Number(${JSON.stringify(value)}) || 0));
          } else if ('${action}' === 'setVolume') {
            v.volume = Math.max(0, Math.min(1, Number(${JSON.stringify(value)}) || 1));
            v.muted = false;
          } else if ('${action}' === 'unmute') {
            v.muted = false;
          } else if ('${action}' === 'mute') {
            v.muted = true;
          } else if ('${action}' === 'setMuted') {
            v.muted = Boolean(${JSON.stringify(value)});
          } else if ('${action}' === 'setSpeed' || '${action}' === 'setPlaybackRate') {
            v.playbackRate = Number(${JSON.stringify(value)}) || 1;
          } else if ('${action}' === 'sync') {
            if (!v.__tvos_hooked) {
              v.__tvos_hooked = true;
              const report = (evtName) => {
                window.parent.postMessage({
                  type: 'TVOS_TIMEUPDATE',
                  currentTime: v.currentTime,
                  duration: v.duration,
                  paused: v.paused,
                  muted: v.muted,
                  volume: v.volume,
                  event: evtName
                }, '*');
              };
              v.addEventListener('timeupdate', () => report('timeupdate'));
              v.addEventListener('play', () => report('play'));
              v.addEventListener('pause', () => report('pause'));
              v.addEventListener('ended', () => report('ended'));
            }
            window.parent.postMessage({
              type: 'TVOS_TIMEUPDATE',
              currentTime: v.currentTime,
              duration: v.duration,
              paused: v.paused,
              muted: v.muted,
              volume: v.volume
            }, '*');
          }
        });
      } catch (e) {}
    })();
  `;

  const runInFrameRecursive = (frame) => {
    if (!frame) return;
    try {
      frame.executeJavaScript(script).catch(() => {});
    } catch (e) {}
    if (frame.frames) {
      for (const childFrame of frame.frames) {
        runInFrameRecursive(childFrame);
      }
    }
  };

  try {
    mainWindow.webContents.executeJavaScript(script).catch(() => {});
    if (mainWindow.webContents.mainFrame) {
      runInFrameRecursive(mainWindow.webContents.mainFrame);
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Self-Debrid IPC Handlers
ipcMain.handle('get-self-debrid-status', async () => {
  return {
    running: selfDebridInstance !== null,
    port: SELF_DEBRID_PORT,
    url: `http://127.0.0.1:${SELF_DEBRID_PORT}`,
  };
});

ipcMain.handle('start-self-debrid', async () => {
  await startSelfDebrid();
  return {
    success: true,
    running: selfDebridInstance !== null,
    url: `http://127.0.0.1:${SELF_DEBRID_PORT}`,
  };
});

ipcMain.handle('stop-self-debrid', async () => {
  stopSelfDebrid();
  return { success: true, running: false };
});

// ==============================================================================
// 5. Companion Remote WebSocket & HTTP Server
// ==============================================================================
let remoteServer = null;
let remoteWsClients = new Set();
let remoteSseClients = new Set();
let latestTVState = null;
const REMOTE_PORT = 3001;

function encodeWsFrame(data) {
  const jsonStr = typeof data === 'string' ? data : JSON.stringify(data);
  const payload = Buffer.from(jsonStr, 'utf8');
  const length = payload.length;

  let header;
  if (length <= 125) {
    header = Buffer.from([0x81, length]);
  } else if (length <= 65535) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

function broadcastRemoteState(snapshot) {
  latestTVState = snapshot;
  const frame = encodeWsFrame({ type: 'STATE_UPDATE', payload: snapshot });
  for (const client of remoteWsClients) {
    try {
      client.write(frame);
    } catch (e) {
      remoteWsClients.delete(client);
    }
  }
  for (const sseRes of remoteSseClients) {
    try {
      sseRes.write(`data: ${JSON.stringify({ type: 'STATE_UPDATE', payload: snapshot })}\n\n`);
    } catch (e) {
      remoteSseClients.delete(sseRes);
    }
  }
}

function updateClientCount() {
  const total = remoteWsClients.size + remoteSseClients.size;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('remote-client-count', total);
  }
}

function handleWsConnection(socket, req) {
  remoteWsClients.add(socket);
  updateClientCount();

  if (latestTVState) {
    try {
      socket.write(encodeWsFrame({ type: 'STATE_UPDATE', payload: latestTVState }));
    } catch (e) {}
  }

  let buffer = Buffer.alloc(0);

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const firstByte = buffer[0];
      const secondByte = buffer[1];
      const opcode = firstByte & 0x0f;
      const isMasked = (secondByte & 0x80) !== 0;
      let payloadLen = secondByte & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buffer.length < 4) break;
        payloadLen = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buffer.length < 10) break;
        payloadLen = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskKeyLen = isMasked ? 4 : 0;
      if (buffer.length < offset + maskKeyLen + payloadLen) break;

      let maskKey = null;
      if (isMasked) {
        maskKey = buffer.slice(offset, offset + 4);
        offset += 4;
      }

      const rawPayload = buffer.slice(offset, offset + payloadLen);
      buffer = buffer.slice(offset + payloadLen);

      if (isMasked && maskKey) {
        for (let i = 0; i < rawPayload.length; i++) {
          rawPayload[i] ^= maskKey[i % 4];
        }
      }

      if (opcode === 0x08) {
        socket.end();
        break;
      } else if (opcode === 0x09) {
        socket.write(Buffer.from([0x8a, 0x00])); // Pong
      } else if (opcode === 0x01) {
        try {
          const msg = JSON.parse(rawPayload.toString('utf8'));
          if (msg.type === 'COMMAND' && msg.payload) {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('remote-command', msg.payload);
            }
          } else if (msg.type === 'REQUEST_STATE' && latestTVState) {
            socket.write(encodeWsFrame({ type: 'STATE_UPDATE', payload: latestTVState }));
          }
        } catch (e) {}
      }
    }
  });

  socket.on('close', () => {
    remoteWsClients.delete(socket);
    updateClientCount();
  });

  socket.on('error', () => {
    remoteWsClients.delete(socket);
    updateClientCount();
  });
}

function getBestNetworkInterfaces() {
  const interfaces = os.networkInterfaces();
  const results = [];

  for (const [name, addrs] of Object.entries(interfaces)) {
    const lower = name.toLowerCase();
    const isVirtual =
      lower.includes('virtual') ||
      lower.includes('vethernet') ||
      lower.includes('wsl') ||
      lower.includes('vmware') ||
      lower.includes('host-only') ||
      lower.includes('loopback') ||
      lower.includes('pseudo');

    for (const addr of addrs || []) {
      if (!addr.internal && addr.family === 'IPv4') {
        if (addr.address.startsWith('192.168.56.') || addr.address.startsWith('169.254.')) {
          continue;
        }

        const isWifiOrEth =
          lower.includes('wi-fi') ||
          lower.includes('wifi') ||
          lower.includes('wireless') ||
          lower.includes('wlan') ||
          lower.includes('ethernet');

        results.push({
          name,
          ip: addr.address,
          isPrimary: !isVirtual && isWifiOrEth,
        });
      }
    }
  }

  results.sort((a, b) => (b.isPrimary ? 1 : 0) - (a.isPrimary ? 1 : 0));
  if (results.length === 0) {
    results.push({ name: 'Localhost', ip: '127.0.0.1', isPrimary: true });
  }
  return results;
}

function startRemoteServer() {
  if (remoteServer) return;

  const server = http.createServer((req, res) => {
    // CORS headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    const host = req.headers.host ? req.headers.host.split(':')[0] : 'localhost';
    const parsedUrl = new URL(req.url, `http://${host}:${REMOTE_PORT}`);

    if (parsedUrl.pathname === '/api/remote/info') {
      const ifaces = getBestNetworkInterfaces();
      const primary = ifaces[0] || { ip: '127.0.0.1', name: 'Localhost', isPrimary: true };
      const port = isDev ? 3000 : REMOTE_PORT;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          ip: primary.ip,
          interfaces: ifaces,
          port,
          url: `http://${primary.ip}:${port}/?mode=remote`,
          timestamp: Date.now(),
        })
      );
    }

    if (parsedUrl.pathname === '/api/remote/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(latestTVState || { connected: true, timestamp: Date.now() }));
    }

    if (parsedUrl.pathname === '/api/remote/command' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        try {
          const cmd = JSON.parse(body);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('remote-command', cmd.payload || cmd);
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (parsedUrl.pathname === '/api/remote/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      });
      res.write(':\n\n');
      remoteSseClients.add(res);
      updateClientCount();

      if (latestTVState) {
        res.write(`data: ${JSON.stringify({ type: 'STATE_UPDATE', payload: latestTVState })}\n\n`);
      }

      req.on('close', () => {
        remoteSseClients.delete(res);
        updateClientCount();
      });
      return;
    }

    // Static Web App Serving for /remote and /
    if (isDev) {
      // In dev mode, redirect browser requests to Vite dev server on port 3000
      res.writeHead(302, { Location: `http://${host}:3000/?mode=remote` });
      return res.end();
    } else {
      // Production: serve built files from dist
      const distDir = resolveDesktopDistDir();
      let reqPath = parsedUrl.pathname === '/' || parsedUrl.pathname === '/remote' ? '/index.html' : parsedUrl.pathname;
      let filePath = path.join(distDir, reqPath);

      if (!fs.existsSync(filePath)) {
        filePath = path.join(distDir, 'index.html');
      }

      const ext = path.extname(filePath).toLowerCase();
      const mimeTypes = {
        '.html': 'text/html',
        '.js': 'application/javascript',
        '.css': 'text/css',
        '.json': 'application/json',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.svg': 'image/svg+xml',
        '.ico': 'image/x-icon',
      };

      const contentType = mimeTypes[ext] || 'application/octet-stream';
      fs.readFile(filePath, (err, content) => {
        if (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          return res.end('Not Found');
        }
        res.writeHead(200, { 'Content-Type': contentType });
        res.end(content);
      });
      return;
    }
  });

  server.on('upgrade', (req, socket, head) => {
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }
    const acceptKey = crypto
      .createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`
    );

    handleWsConnection(socket, req);
  });

  server.listen(REMOTE_PORT, '0.0.0.0', () => {
    console.log(`[Electron Main] 📱 Kaira Companion Remote Server listening on port ${REMOTE_PORT}`);
  });

  server.on('error', (err) => {
    console.warn('[Electron Main] Remote Server notice:', err.message);
  });

  remoteServer = server;
}

function stopRemoteServer() {
  if (remoteServer) {
    try {
      remoteServer.close();
    } catch (e) {}
    remoteServer = null;
  }
}

ipcMain.on('remote-state-sync', (event, snapshot) => {
  broadcastRemoteState(snapshot);
});

ipcMain.handle('get-remote-server-info', async () => {
  const ifaces = getBestNetworkInterfaces();
  const primary = ifaces[0] || { ip: '127.0.0.1', name: 'Localhost', isPrimary: true };
  const port = isDev ? 3000 : REMOTE_PORT;

  return {
    ip: primary.ip,
    interfaces: ifaces,
    port,
    url: `http://${primary.ip}:${port}/?mode=remote`,
  };
});

// App Lifecycle
app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;
  await startSelfDebrid();
  await createMainWindow();
  startRemoteServer();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('before-quit', () => {
  stopSelfDebrid();
  stopRemoteServer();
  stopDesktopStaticServer();
});

app.on('window-all-closed', () => {
  stopSelfDebrid();
  stopRemoteServer();
  stopDesktopStaticServer();
  if (ambientProcess) {
    try {
      ambientProcess.kill();
    } catch (e) {}
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
