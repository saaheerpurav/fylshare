const { app, BrowserWindow, clipboard, dialog, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { execFileSync, spawn } = require('child_process');
const express = require('express');
const Busboy = require('busboy');
const QRCode = require('qrcode');
const mime = require('mime-types');
const { WebSocketServer } = require('ws');

const DEFAULT_PORT = 5000;
const MAX_PORT_TRIES = 20;

let mainWindow;
let httpServer;
let wsServer;
let transferProcess;
let port = DEFAULT_PORT;
let pairingToken = crypto.randomBytes(16).toString('hex');
let qrDataUrl = '';
let connectUrl = '';

const state = {
  pcName: os.hostname(),
  saveFolder: '',
  received: [],
  outgoing: [],
  transfers: [],
  requests: []
};

function appPaths() {
  const userData = app.getPath('userData');
  return {
    userData,
    db: path.join(userData, 'state.json')
  };
}

function safeName(name) {
  const base = path.basename(name || 'file');
  return base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim() || 'file';
}

function uniquePath(folder, originalName) {
  const parsed = path.parse(safeName(originalName));
  let candidate = path.join(folder, parsed.base);
  let index = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(folder, `${parsed.name} ${index}${parsed.ext}`);
    index += 1;
  }
  return candidate;
}

function fileKind(fileName, mimeType) {
  const detected = mimeType || mime.lookup(fileName) || 'application/octet-stream';
  if (detected.startsWith('image/')) return 'photo';
  if (detected.startsWith('video/')) return 'video';
  if (detected.startsWith('text/')) return 'text-file';
  return 'file';
}

function kindFolder(kind) {
  return '';
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  return `${value.toFixed(value >= 10 || exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

function getInterfaceAddresses() {
  let defaultRouteIp = '';
  if (process.platform === 'win32') {
    try {
      const script = [
        "$route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Sort-Object RouteMetric,InterfaceMetric | Select-Object -First 1;",
        "if ($route) {",
        "  $ip = Get-NetIPAddress -AddressFamily IPv4 -InterfaceIndex $route.ifIndex | Where-Object { $_.AddressState -eq 'Preferred' -and $_.IPAddress -notlike '169.254.*' } | Select-Object -First 1 -ExpandProperty IPAddress;",
        "  if ($ip) { Write-Output $ip }",
        "}"
      ].join(' ');
      defaultRouteIp = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8', timeout: 2500 }).trim();
    } catch {
      // Fall through to cross-platform interface selection.
    }
  }

  const interfaces = os.networkInterfaces();
  const candidates = [];

  for (const [name, entries] of Object.entries(interfaces)) {
    const lowerName = name.toLowerCase();
    const virtual = lowerName.includes('vmware')
      || lowerName.includes('virtual')
      || lowerName.includes('vpn')
      || lowerName.includes('proton')
      || lowerName.includes('bluetooth')
      || lowerName.includes('loopback');

    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal && !entry.address.startsWith('169.254.')) {
        candidates.push({
          address: entry.address,
          name: entry.address === defaultRouteIp ? 'active network' : lowerName,
          virtual,
          preferred: entry.address === defaultRouteIp
        });
      }
    }
  }

  return candidates;
}

function sortedLanAddresses() {
  const candidates = getInterfaceAddresses();
  const physical = candidates.filter((entry) => !entry.virtual);
  const preferred = physical.find((entry) => entry.name.includes('wi-fi') || entry.name.includes('wifi') || entry.name.includes('wlan'))
    || physical.find((entry) => entry.preferred)
    || physical.find((entry) => entry.name.includes('ethernet'))
    || physical.find((entry) => entry.address.startsWith('192.168.'))
    || physical.find((entry) => entry.address.startsWith('10.'))
    || physical.find((entry) => entry.address.startsWith('172.'))
    || candidates.find((entry) => entry.address.startsWith('192.168.'))
    || candidates.find((entry) => entry.address.startsWith('10.'))
    || candidates.find((entry) => entry.address.startsWith('172.'))
    || candidates[0];

  const seen = new Set();
  const ordered = [preferred, ...physical, ...candidates]
    .filter(Boolean)
    .filter((entry) => {
      if (seen.has(entry.address)) return false;
      seen.add(entry.address);
      return true;
    });

  return ordered.length ? ordered : [{ address: '127.0.0.1', name: 'this computer', virtual: false }];
}

function getLanAddress() {
  return sortedLanAddresses()[0].address;
}

async function ensureFolders() {
  state.saveFolder = app.getPath('desktop');

  await fsp.mkdir(state.saveFolder, { recursive: true });
}

async function loadState() {
  state.received = [];
  state.outgoing = [];
  state.transfers = [];
  state.requests = [];
  await ensureFolders();
}

async function persistState() {
  await Promise.resolve();
}

function publicState() {
  return {
    pcName: state.pcName,
    saveFolder: state.saveFolder,
    received: state.received,
    outgoing: state.outgoing.map((item) => ({
      id: item.id,
      type: item.type,
      name: item.name,
      kind: item.kind,
      size: item.size,
      sizeLabel: item.sizeLabel,
      createdAt: item.createdAt,
      status: item.status,
      text: item.type === 'text' ? item.text : undefined
    })),
    transfers: state.transfers,
    requests: state.requests,
    connectUrl,
    qrDataUrl,
    port
  };
}

function sendState() {
  const nextState = publicState();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('app:state', nextState);
  }

  const payload = JSON.stringify({ type: 'state', state: phoneState() });
  if (wsServer) {
    for (const client of wsServer.clients) {
      if (client.readyState === 1) client.send(payload);
    }
  }
}

function sendTransferProcessState() {
  if (transferProcess && transferProcess.connected) {
    transferProcess.send({
      type: 'state',
      saveFolder: state.saveFolder,
      outgoing: state.outgoing
    });
  }
}

function phoneState() {
  return {
    pcName: state.pcName,
    outgoing: state.outgoing.map((item) => ({
      id: item.id,
      type: item.type,
      name: item.name,
      kind: item.kind,
      size: item.size,
      sizeLabel: item.sizeLabel,
      createdAt: item.createdAt,
      status: item.status,
      text: item.type === 'text' ? item.text : undefined
    }))
  };
}

function auth(req, res, next) {
  const token = req.query.token || req.get('x-fylshare-token');
  if (token && token !== pairingToken) {
    res.status(401).json({ error: 'This connection is no longer available. Scan the code again.' });
    return;
  }
  next();
}

function recordRequest(req) {
  const address = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
  state.requests.unshift({
    address: String(address),
    path: req.originalUrl || req.url,
    method: req.method,
    createdAt: new Date().toISOString()
  });
  state.requests = state.requests.slice(0, 20);
  sendState();
}

function createTransfer(name) {
  const transfer = {
    id: crypto.randomUUID(),
    name,
    progress: 0,
    status: 'receiving',
    createdAt: new Date().toISOString()
  };
  state.transfers.unshift(transfer);
  state.transfers = state.transfers.slice(0, 8);
  sendState();
  return transfer;
}

async function saveIncomingText(text) {
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const item = {
    id,
    type: 'text',
    kind: 'text',
    name: 'Text note',
    text,
    size: Buffer.byteLength(text, 'utf8'),
    sizeLabel: formatBytes(Buffer.byteLength(text, 'utf8')),
    createdAt
  };

  state.received.unshift(item);
  state.received = state.received.slice(0, 250);
  await persistState();
  sendState();
  return item;
}

async function addOutgoingPath(filePath) {
  const stat = await fsp.stat(filePath);
  if (!stat.isFile()) return null;

  const name = path.basename(filePath);
  const kind = fileKind(name, mime.lookup(filePath));
  const item = {
    id: crypto.randomUUID(),
    type: 'file',
    kind,
    name,
    path: filePath,
    size: stat.size,
    sizeLabel: formatBytes(stat.size),
    createdAt: new Date().toISOString(),
    status: 'Ready'
  };

  state.outgoing.unshift(item);
  return item;
}

async function refreshConnectInfo() {
  const addresses = sortedLanAddresses();
  const host = addresses[0].address;
  connectUrl = `http://${host}:${port}`;
  qrDataUrl = await QRCode.toDataURL(connectUrl, {
    margin: 1,
    width: 280,
    color: {
      dark: '#111827',
      light: '#ffffff'
    }
  });
}

function waitForListen(server, attemptPort) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(attemptPort, '0.0.0.0');
  });
}

function startNodeTransferService() {
  return new Promise((resolve, reject) => {
    transferProcess = spawn('node.exe', [path.join(__dirname, 'transfer-server.cjs')], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc']
    });

    let settled = false;

    transferProcess.on('message', async (message) => {
      if (message.type === 'listening') {
        port = message.port;
        await refreshConnectInfo();
        settled = true;
        resolve();
        return;
      }

      if (message.type === 'fatal') {
        if (!settled) {
          settled = true;
          reject(new Error(message.error));
        }
        return;
      }

      if (message.type === 'request') {
        state.requests.unshift(message.request);
        state.requests = state.requests.slice(0, 20);
        sendState();
        return;
      }

      if (message.type === 'transfer') {
        const existing = state.transfers.findIndex((item) => item.id === message.transfer.id);
        if (existing >= 0) state.transfers[existing] = message.transfer;
        else state.transfers.unshift(message.transfer);
        state.transfers = state.transfers.slice(0, 8);
        sendState();
        return;
      }

      if (message.type === 'received') {
        state.received.unshift(...message.items);
        state.received = state.received.slice(0, 250);
        await persistState();
        sendState();
        return;
      }

      if (message.type === 'outgoing-status') {
        const item = state.outgoing.find((entry) => entry.id === message.id);
        if (item) {
          item.status = message.status;
          await persistState();
          sendState();
          sendTransferProcessState();
        }
      }
    });

    transferProcess.on('exit', (code) => {
      transferProcess = null;
      if (!settled) {
        settled = true;
        reject(new Error(`Transfer service exited before listening (${code ?? 'unknown'})`));
      }
    });

    transferProcess.send({
      type: 'start',
      config: {
        port: DEFAULT_PORT,
        saveFolder: state.saveFolder,
        outgoing: state.outgoing
      }
    });
  });
}

async function startTransferService() {
  await startNodeTransferService();
  return;

  const web = express();
  web.use(express.json({ limit: '2mb' }));
  web.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'content-type,x-fylshare-token');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    recordRequest(req);
    next();
  });

  web.get('/ping', (req, res) => {
    res.type('text/plain').send('FylShare is reachable');
  });

  web.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'phone', 'index.html'));
  });

  web.use(express.static(path.join(__dirname, '..', 'phone')));

  web.get('/api/bootstrap', auth, (req, res) => {
    res.json(phoneState());
  });

  web.post('/api/text', auth, async (req, res) => {
    const text = String(req.body?.text || '').trim();
    if (!text) {
      res.status(400).json({ error: 'Enter text before sending.' });
      return;
    }

    const item = await saveIncomingText(text);
    res.json({ ok: true, item });
  });

  web.post('/api/upload', auth, (req, res) => {
    const busboy = Busboy({ headers: req.headers });
    const saved = [];
    const writes = [];

    busboy.on('file', (field, file, info) => {
      const name = safeName(info.filename);
      const kind = fileKind(name, info.mimeType);
      const folder = path.join(state.saveFolder, kindFolder(kind));
      const transfer = createTransfer(name);

      const writePromise = fsp.mkdir(folder, { recursive: true }).then(() => new Promise((resolve, reject) => {
        const target = uniquePath(folder, name);
        const output = fs.createWriteStream(target);
        let bytes = 0;
        let lastUpdate = Date.now();

        file.on('data', (chunk) => {
          bytes += chunk.length;
          const now = Date.now();
          if (now - lastUpdate > 200) {
            transfer.progress = Math.min(95, transfer.progress + 4);
            sendState();
            lastUpdate = now;
          }
        });

        file.on('error', reject);
        output.on('error', reject);
        output.on('finish', () => {
          transfer.progress = 100;
          transfer.status = 'complete';

          const item = {
            id: crypto.randomUUID(),
            type: 'file',
            kind,
            name: path.basename(target),
            originalName: name,
            path: target,
            size: bytes,
            sizeLabel: formatBytes(bytes),
            createdAt: new Date().toISOString()
          };

          saved.push(item);
          resolve();
        });

        file.pipe(output);
      }));

      writes.push(writePromise);
    });

    busboy.on('error', (error) => {
      res.status(500).json({ error: error.message });
    });

    busboy.on('finish', async () => {
      try {
        await Promise.all(writes);
        state.received.unshift(...saved.reverse());
        state.received = state.received.slice(0, 250);
        await persistState();
        sendState();
        res.json({ ok: true, files: saved });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    req.pipe(busboy);
  });

  web.get('/api/outgoing', auth, (req, res) => {
    res.json(phoneState());
  });

  web.get('/api/outgoing/:id/download', auth, (req, res) => {
    const item = state.outgoing.find((entry) => entry.id === req.params.id && entry.type === 'file');
    if (!item || !fs.existsSync(item.path)) {
      res.status(404).send('This item is no longer available.');
      return;
    }

    item.status = 'Opened';
    persistState().catch(() => {});
    sendState();
    res.download(item.path, item.name);
  });

  web.post('/api/outgoing/:id/copied', auth, async (req, res) => {
    const item = state.outgoing.find((entry) => entry.id === req.params.id);
    if (item) {
      item.status = item.type === 'text' ? 'Copied' : 'Opened';
      await persistState();
      sendState();
    }
    res.json({ ok: true });
  });

  web.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'phone', 'index.html'));
  });

  for (let offset = 0; offset < MAX_PORT_TRIES; offset += 1) {
    const attempt = DEFAULT_PORT + offset;
    const server = http.createServer(web);
    try {
      await waitForListen(server, attempt);
      httpServer = server;
      port = attempt;
      break;
    } catch (error) {
      if (error.code !== 'EADDRINUSE' || offset === MAX_PORT_TRIES - 1) throw error;
    }
  }

  wsServer = new WebSocketServer({ server: httpServer, path: '/events' });
  wsServer.on('connection', (socket, req) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const token = url.searchParams.get('token');
    if (token && token !== pairingToken) {
      socket.close();
      return;
    }
    socket.send(JSON.stringify({ type: 'state', state: phoneState() }));
  });

  await refreshConnectInfo();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 980,
    minHeight: 680,
    title: 'FylShare',
    icon: path.join(__dirname, '..', 'desktop', 'assets', 'logo.png'),
    backgroundColor: '#f7f8fb',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.maximize();
  mainWindow.loadFile(path.join(__dirname, '..', 'desktop', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
}

ipcMain.handle('app:get-state', () => publicState());

ipcMain.handle('app:select-save-folder', async () => {
  await ensureFolders();
  await persistState();
  sendTransferProcessState();
  sendState();
  return publicState();
});

ipcMain.handle('app:open-save-folder', async () => {
  await ensureFolders();
  await shell.openPath(state.saveFolder);
});

ipcMain.handle('app:copy-connect-url', () => {
  clipboard.writeText(connectUrl);
});

ipcMain.handle('app:refresh-pairing', async () => {
  pairingToken = crypto.randomBytes(16).toString('hex');
  await refreshConnectInfo();
  sendState();
  return publicState();
});

ipcMain.handle('app:add-outgoing-files', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose items to share',
    properties: ['openFile', 'multiSelections']
  });
  if (!result.canceled) {
    for (const filePath of result.filePaths) {
      await addOutgoingPath(filePath);
    }
    await persistState();
    sendTransferProcessState();
    sendState();
  }
  return publicState();
});

ipcMain.handle('app:add-outgoing-dropped-files', async (_event, paths) => {
  for (const filePath of Array.isArray(paths) ? paths : []) {
    await addOutgoingPath(filePath);
  }
  sendTransferProcessState();
  sendState();
  return publicState();
});

ipcMain.handle('app:add-outgoing-text', async (_event, text) => {
  const cleanText = String(text || '').trim();
  if (!cleanText) return publicState();
  state.outgoing.unshift({
    id: crypto.randomUUID(),
    type: 'text',
    kind: 'text',
    name: 'Text note',
    text: cleanText,
    size: Buffer.byteLength(cleanText, 'utf8'),
    sizeLabel: formatBytes(Buffer.byteLength(cleanText, 'utf8')),
    createdAt: new Date().toISOString(),
    status: 'Ready'
  });
  await persistState();
  sendTransferProcessState();
  sendState();
  return publicState();
});

ipcMain.handle('app:remove-outgoing', async (_event, id) => {
  state.outgoing = state.outgoing.filter((item) => item.id !== id);
  await persistState();
  sendTransferProcessState();
  sendState();
  return publicState();
});

ipcMain.handle('app:reveal-received', async (_event, id) => {
  const item = state.received.find((entry) => entry.id === id);
  if (item?.path && fs.existsSync(item.path)) shell.showItemInFolder(item.path);
});

ipcMain.handle('app:copy-text', (_event, text) => {
  clipboard.writeText(String(text || ''));
});

app.whenReady().then(async () => {
  await loadState();
  await startTransferService();
  createWindow();
  sendState();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (transferProcess && transferProcess.connected) transferProcess.send({ type: 'shutdown' });
  if (wsServer) wsServer.close();
  if (httpServer) httpServer.close();
});
