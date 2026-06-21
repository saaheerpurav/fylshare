const token = new URLSearchParams(window.location.search).get('token') || localStorage.getItem('fylshare-token') || '';
if (token) localStorage.setItem('fylshare-token', token);

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));

let state = { pcName: 'FylShare', outgoing: [] };
let uploadQueue = [];
let activeUploads = 0;
const maxUploads = 3;
const createId = () => crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

function headers(extra = {}) {
  return { 'x-fylshare-token': token, ...extra };
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  return `${value.toFixed(value >= 10 || exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

function formatSpeed(bytesPerSecond) {
  return `${formatBytes(bytesPerSecond)}/s`;
}

function setConnection(label) {
  $('#connectionState').textContent = label;
}

function empty(message) {
  const node = document.createElement('div');
  node.className = 'empty';
  node.textContent = message;
  return node;
}

function renderQueue() {
  const target = $('#uploadQueue');
  target.replaceChildren();
  if (!uploadQueue.length) {
    target.append(empty('Selected items will appear here.'));
    return;
  }

  uploadQueue.forEach((item) => {
    const node = document.createElement('div');
    node.className = 'upload-item';
    node.innerHTML = `
      <div class="row">
        <div class="title"></div>
        <div class="meta"></div>
      </div>
      <div class="bar"><span></span></div>
    `;
    node.querySelector('.title').textContent = item.file.name;
    const meta = node.querySelector('.meta');
    if (item.status === 'done') {
      meta.textContent = `Sent - ${formatBytes(item.file.size)}`;
    } else if (item.status === 'error') {
      meta.textContent = 'Failed';
    } else {
      const sent = item.loaded ? `${formatBytes(item.loaded)} of ${formatBytes(item.file.size)}` : formatBytes(item.file.size);
      const speed = item.speedBytesPerSecond ? ` - ${formatSpeed(item.speedBytesPerSecond)}` : '';
      meta.textContent = `${Math.round(item.progress)}% - ${sent}${speed}`;
    }
    node.querySelector('.bar span').style.width = `${item.progress}%`;
    target.append(node);
  });
}

function queueFiles(files) {
  for (const file of files) {
    uploadQueue.unshift({
      id: createId(),
      file,
      progress: 0,
      loaded: 0,
      startedAt: 0,
      speedBytesPerSecond: 0,
      status: 'queued'
    });
  }
  renderQueue();
  pumpUploads();
}

function pumpUploads() {
  while (activeUploads < maxUploads) {
    const next = uploadQueue.find((item) => item.status === 'queued');
    if (!next) return;
    uploadFile(next);
  }
}

function uploadFile(item) {
  activeUploads += 1;
  item.status = 'sending';
  renderQueue();

  const form = new FormData();
  form.append('size:file', String(item.file.size));
  form.append('file', item.file, item.file.name);
  item.startedAt = Date.now();

  const xhr = new XMLHttpRequest();
  xhr.open('POST', `/api/upload?token=${encodeURIComponent(token)}`);
  xhr.setRequestHeader('x-fylshare-token', token);

  xhr.upload.onprogress = (event) => {
    if (event.lengthComputable) {
      const elapsedSeconds = Math.max((Date.now() - item.startedAt) / 1000, 0.001);
      item.loaded = event.loaded;
      item.progress = Math.min(99, (event.loaded / event.total) * 100);
      item.speedBytesPerSecond = event.loaded / elapsedSeconds;
      renderQueue();
    }
  };

  xhr.onload = () => {
    item.progress = xhr.status >= 200 && xhr.status < 300 ? 100 : item.progress;
    item.loaded = xhr.status >= 200 && xhr.status < 300 ? item.file.size : item.loaded;
    item.status = xhr.status >= 200 && xhr.status < 300 ? 'done' : 'error';
    activeUploads -= 1;
    renderQueue();
    pumpUploads();
  };

  xhr.onerror = () => {
    item.status = 'error';
    activeUploads -= 1;
    renderQueue();
    pumpUploads();
  };

  xhr.send(form);
}

async function sendText() {
  const input = $('#textInput');
  const text = input.value.trim();
  if (!text) return;

  const response = await fetch('/api/text', {
    method: 'POST',
    headers: headers({ 'content-type': 'application/json' }),
    body: JSON.stringify({ text })
  });

  if (response.ok) {
    input.value = '';
    const file = new File([text], 'Text note.txt', { type: 'text/plain' });
    uploadQueue.unshift({ id: createId(), file, progress: 100, status: 'done' });
    renderQueue();
  } else {
    setConnection('Scan again');
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const helper = document.createElement('textarea');
    helper.value = text;
    helper.style.position = 'fixed';
    helper.style.left = '-9999px';
    document.body.append(helper);
    helper.focus();
    helper.select();
    const copied = document.execCommand('copy');
    helper.remove();
    return copied;
  }
}

function downloadUrl(item) {
  return `/api/outgoing/${item.id}/download?token=${encodeURIComponent(token)}`;
}

async function markOpened(item) {
  await fetch(`/api/outgoing/${item.id}/copied`, {
    method: 'POST',
    headers: headers({ 'content-type': 'application/json' })
  }).catch(() => {});
}

async function shareItem(item) {
  if (item.type === 'text' && navigator.share) {
    await navigator.share({ text: item.text }).catch(() => {});
    await markOpened(item);
    return;
  }

  if (item.type === 'file' && navigator.share) {
    window.location.href = downloadUrl(item);
    await markOpened(item);
  }
}

function receiveRow(item) {
  const node = document.createElement('div');
  node.className = 'receive-item';

  const title = document.createElement('div');
  title.className = 'row';
  const name = document.createElement('div');
  name.className = 'title';
  name.textContent = item.type === 'text' ? 'Text note' : item.name;
  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.textContent = item.sizeLabel || '';
  title.append(name, meta);
  node.append(title);

  if (item.type === 'text') {
    const preview = document.createElement('div');
    preview.className = 'text-preview';
    preview.textContent = item.text;
    node.append(preview);

    const actions = document.createElement('div');
    actions.className = 'actions';

    const copy = document.createElement('button');
    copy.className = 'primary';
    copy.textContent = 'Copy';
    copy.addEventListener('click', async () => {
      await copyText(item.text);
      await markOpened(item);
      copy.textContent = 'Copied';
    });

    const share = document.createElement('button');
    share.className = 'secondary';
    share.textContent = 'Share';
    share.addEventListener('click', () => shareItem(item));

    actions.append(copy, share);
    node.append(actions);
    return node;
  }

  const actions = document.createElement('div');
  actions.className = 'actions three';

  const save = document.createElement('a');
  save.className = 'primary';
  save.textContent = item.kind === 'photo' || item.kind === 'video' ? 'Save' : 'Download';
  save.href = downloadUrl(item);
  save.download = item.name;
  save.addEventListener('click', () => markOpened(item));

  const open = document.createElement('a');
  open.className = 'secondary';
  open.textContent = 'Open';
  open.href = downloadUrl(item);
  open.target = '_blank';
  open.rel = 'noreferrer';
  open.addEventListener('click', () => markOpened(item));

  const share = document.createElement('button');
  share.className = 'secondary';
  share.textContent = 'Share';
  share.addEventListener('click', () => shareItem(item));

  actions.append(save, open, share);
  node.append(actions);
  return node;
}

function renderOutgoing() {
  $('#pcName').textContent = state.pcName || 'FylShare';
  const target = $('#outgoingList');
  target.replaceChildren();

  if (!state.outgoing.length) {
    target.append(empty('Items shared from the PC will appear here.'));
    return;
  }

  state.outgoing.forEach((item) => target.append(receiveRow(item)));
}

async function loadState() {
  const response = await fetch('/api/bootstrap', { headers: headers() });
  if (!response.ok) {
    setConnection('Scan again');
    return;
  }
  state = await response.json();
  setConnection('Ready');
  renderOutgoing();
}

function bind() {
  $$('.tabs button').forEach((button) => {
    button.addEventListener('click', () => {
      $$('.tabs button').forEach((node) => node.classList.toggle('active', node === button));
      $$('.view').forEach((node) => node.classList.toggle('active', node.id === button.dataset.view));
    });
  });

  $('#pickMedia').addEventListener('click', () => $('#mediaInput').click());
  $('#pickFiles').addEventListener('click', () => $('#fileInput').click());
  $('#mediaInput').addEventListener('change', (event) => queueFiles(event.target.files));
  $('#fileInput').addEventListener('change', (event) => queueFiles(event.target.files));
  $('#sendText').addEventListener('click', sendText);
  $('#refreshList').addEventListener('click', loadState);
  $('#clearQueue').addEventListener('click', () => {
    uploadQueue = uploadQueue.filter((item) => item.status === 'sending');
    renderQueue();
  });
}

bind();
renderQueue();
renderOutgoing();
loadState();
setInterval(loadState, 1500);
