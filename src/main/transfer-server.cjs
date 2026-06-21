const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const Busboy = require('busboy');
const mime = require('mime-types');

const MAX_PORT_TRIES = 20;

let saveFolder = '';
let outgoing = [];
let server;

function send(message) {
  if (process.send) process.send(message);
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

async function ensureFolders() {
  await fsp.mkdir(saveFolder, { recursive: true });
}

function phoneState() {
  return {
    outgoing: outgoing.map((item) => ({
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

function recordRequest(req) {
  send({
    type: 'request',
    request: {
      address: String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown'),
      path: req.originalUrl || req.url,
      method: req.method,
      createdAt: new Date().toISOString()
    }
  });
}

async function saveIncomingText(text) {
  const item = {
    id: crypto.randomUUID(),
    type: 'text',
    kind: 'text',
    name: 'Text note',
    text,
    size: Buffer.byteLength(text, 'utf8'),
    sizeLabel: formatBytes(Buffer.byteLength(text, 'utf8')),
    createdAt: new Date().toISOString()
  };
  send({ type: 'received', items: [item] });
  return item;
}

function makeApp() {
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

  const phoneDir = path.join(__dirname, '..', 'phone');

  web.get('/ping', (req, res) => {
    res.type('text/plain').send('FylShare is reachable');
  });

  web.get('/', (req, res) => {
    res.sendFile(path.join(phoneDir, 'index.html'));
  });

  web.use(express.static(phoneDir));

  web.get('/api/bootstrap', (req, res) => {
    res.json(phoneState());
  });

  web.post('/api/text', async (req, res) => {
    const text = String(req.body?.text || '').trim();
    if (!text) {
      res.status(400).json({ error: 'Enter text before sending.' });
      return;
    }
    res.json({ ok: true, item: await saveIncomingText(text) });
  });

  web.post('/api/upload', (req, res) => {
    const busboy = Busboy({ headers: req.headers });
    const saved = [];
    const writes = [];
    const declaredSizes = new Map();

    busboy.on('field', (field, value) => {
      if (field.startsWith('size:')) {
        const size = Number(value);
        if (Number.isFinite(size) && size > 0) declaredSizes.set(field.slice(5), size);
      }
    });

    busboy.on('file', (field, file, info) => {
      const name = safeName(info.filename);
      const kind = fileKind(name, info.mimeType);
      const folder = path.join(saveFolder, kindFolder(kind));
      const totalBytes = declaredSizes.get(field) || 0;
      const startedAt = Date.now();
      const transfer = {
        id: crypto.randomUUID(),
        name,
        progress: 0,
        bytes: 0,
        totalBytes,
        sizeLabel: totalBytes ? formatBytes(totalBytes) : '',
        speedBytesPerSecond: 0,
        speedLabel: '',
        status: 'receiving',
        createdAt: new Date().toISOString()
      };
      send({ type: 'transfer', transfer });

      const writePromise = fsp.mkdir(folder, { recursive: true }).then(() => new Promise((resolve, reject) => {
        const target = uniquePath(folder, name);
        const output = fs.createWriteStream(target);
        let bytes = 0;
        let lastUpdate = Date.now();

        file.on('data', (chunk) => {
          bytes += chunk.length;
          const now = Date.now();
          if (now - lastUpdate > 250) {
            const elapsedSeconds = Math.max((now - startedAt) / 1000, 0.001);
            transfer.bytes = bytes;
            transfer.progress = totalBytes ? Math.min(99, (bytes / totalBytes) * 100) : 0;
            transfer.speedBytesPerSecond = bytes / elapsedSeconds;
            transfer.speedLabel = `${formatBytes(transfer.speedBytesPerSecond)}/s`;
            send({ type: 'transfer', transfer });
            lastUpdate = now;
          }
        });

        file.on('error', reject);
        output.on('error', reject);
        output.on('finish', () => {
          transfer.progress = 100;
          transfer.bytes = bytes;
          transfer.totalBytes = totalBytes || bytes;
          transfer.sizeLabel = formatBytes(transfer.totalBytes);
          const elapsedSeconds = Math.max((Date.now() - startedAt) / 1000, 0.001);
          transfer.speedBytesPerSecond = bytes / elapsedSeconds;
          transfer.speedLabel = `${formatBytes(transfer.speedBytesPerSecond)}/s`;
          transfer.status = 'complete';
          send({ type: 'transfer', transfer });
          saved.push({
            id: crypto.randomUUID(),
            type: 'file',
            kind,
            name: path.basename(target),
            originalName: name,
            path: target,
            size: bytes,
            sizeLabel: formatBytes(bytes),
            createdAt: new Date().toISOString()
          });
          resolve();
        });

        file.pipe(output);
      }));

      writes.push(writePromise);
    });

    busboy.on('error', (error) => res.status(500).json({ error: error.message }));
    busboy.on('finish', async () => {
      try {
        await Promise.all(writes);
        send({ type: 'received', items: saved.reverse() });
        res.json({ ok: true, files: saved });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    req.pipe(busboy);
  });

  web.get('/api/outgoing', (req, res) => {
    res.json(phoneState());
  });

  web.get('/api/outgoing/:id/download', (req, res) => {
    const item = outgoing.find((entry) => entry.id === req.params.id && entry.type === 'file');
    if (!item || !fs.existsSync(item.path)) {
      res.status(404).send('This item is no longer available.');
      return;
    }
    item.status = 'Opened';
    send({ type: 'outgoing-status', id: item.id, status: item.status });
    res.download(item.path, item.name);
  });

  web.post('/api/outgoing/:id/copied', (req, res) => {
    const item = outgoing.find((entry) => entry.id === req.params.id);
    if (item) {
      item.status = item.type === 'text' ? 'Copied' : 'Opened';
      send({ type: 'outgoing-status', id: item.id, status: item.status });
    }
    res.json({ ok: true });
  });

  web.get('*', (req, res) => {
    res.sendFile(path.join(phoneDir, 'index.html'));
  });

  return web;
}

function listenOn(serverToStart, attemptPort) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      serverToStart.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      serverToStart.off('error', onError);
      resolve();
    };
    serverToStart.once('error', onError);
    serverToStart.once('listening', onListening);
    serverToStart.listen(attemptPort, '0.0.0.0');
  });
}

async function start(config) {
  saveFolder = config.saveFolder;
  outgoing = config.outgoing || [];
  await ensureFolders();

  for (let offset = 0; offset < MAX_PORT_TRIES; offset += 1) {
    const attempt = config.port + offset;
    const candidate = http.createServer(makeApp());
    try {
      await listenOn(candidate, attempt);
      server = candidate;
      send({ type: 'listening', port: attempt });
      return;
    } catch (error) {
      if (error.code !== 'EADDRINUSE' || offset === MAX_PORT_TRIES - 1) {
        send({ type: 'fatal', error: error.message });
        return;
      }
    }
  }
}

process.on('message', async (message) => {
  if (message.type === 'start') {
    start(message.config).catch((error) => send({ type: 'fatal', error: error.message }));
  }
  if (message.type === 'state') {
    if (message.saveFolder) {
      saveFolder = message.saveFolder;
      await ensureFolders();
    }
    if (Array.isArray(message.outgoing)) outgoing = message.outgoing;
  }
  if (message.type === 'shutdown') {
    if (server) server.close();
    process.exit(0);
  }
});
