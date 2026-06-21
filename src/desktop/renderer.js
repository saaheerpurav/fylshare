let currentState = null;

const $ = (selector) => document.querySelector(selector);

const labels = {
  photo: 'Photo',
  video: 'Video',
  file: 'File',
  text: 'Text',
  'text-file': 'File'
};

function iconFor(item) {
  if (item.kind === 'photo') return 'IMG';
  if (item.kind === 'video') return 'VID';
  if (item.type === 'text' || item.kind === 'text') return 'TXT';
  return 'DOC';
}

function timeLabel(value) {
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: 'numeric',
      minute: '2-digit',
      month: 'short',
      day: 'numeric'
    }).format(new Date(value));
  } catch {
    return '';
  }
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  return `${value.toFixed(value >= 10 || exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

function empty(message) {
  const node = document.createElement('div');
  node.className = 'empty';
  node.textContent = message;
  return node;
}

function itemRow(item, options = {}) {
  const row = document.createElement('div');
  row.className = 'item';

  const icon = document.createElement('div');
  icon.className = 'item-icon';
  icon.textContent = iconFor(item);

  const body = document.createElement('div');
  const title = document.createElement('div');
  title.className = 'item-title';
  title.textContent = item.type === 'text' ? item.text : item.name;

  const meta = document.createElement('div');
  meta.className = 'item-meta';
  const parts = [labels[item.kind] || labels[item.type] || 'Item', item.sizeLabel, timeLabel(item.createdAt), item.status].filter(Boolean);
  meta.textContent = parts.join(' - ');
  body.append(title, meta);

  const actions = document.createElement('div');
  actions.className = 'item-actions';

  if (options.received) {
    if (item.type === 'text') {
      const copy = document.createElement('button');
      copy.className = 'secondary small';
      copy.textContent = 'Copy';
      copy.addEventListener('click', () => window.fylshare.copyText(item.text));
      actions.append(copy);
    } else {
      const reveal = document.createElement('button');
      reveal.className = 'secondary small';
      reveal.textContent = 'Show';
      reveal.addEventListener('click', () => window.fylshare.revealReceived(item.id));
      actions.append(reveal);
    }
  }

  if (options.shared) {
    const remove = document.createElement('button');
    remove.className = 'secondary small';
    remove.textContent = 'Remove';
    remove.addEventListener('click', async () => {
      currentState = await window.fylshare.removeOutgoing(item.id);
      render(currentState);
    });
    actions.append(remove);
  }

  row.append(icon, body, actions);
  return row;
}

function renderList(target, items, options, emptyText) {
  target.replaceChildren();
  if (!items.length) {
    if (!emptyText) return;
    target.append(empty(emptyText));
    return;
  }
  items.forEach((item) => target.append(itemRow(item, options)));
}

function renderTransfers(transfers) {
  const strip = $('#transferStrip');
  strip.replaceChildren();
  transfers
    .filter((item) => item.status !== 'complete')
    .slice(0, 3)
    .forEach((item) => {
      const node = document.createElement('div');
      node.className = 'transfer';
      const percent = Number.isFinite(item.progress) ? `${Math.round(item.progress)}%` : 'Receiving';
      const bytes = item.totalBytes ? `${formatBytes(item.bytes || 0)} of ${formatBytes(item.totalBytes)}` : formatBytes(item.bytes || 0);
      const speed = item.speedLabel ? ` - ${item.speedLabel}` : '';
      node.textContent = `${percent} - ${item.name} - ${bytes}${speed}`;
      strip.append(node);
    });
}

function render(state) {
  currentState = state;
  $('#connectUrl').textContent = state.connectUrl || 'Preparing connection...';
  $('#qrCode').src = state.qrDataUrl || '';
  $('#receivedCount').textContent = state.received.length;
  $('#sharedCount').textContent = state.outgoing.length;

  renderTransfers(state.transfers);
  renderList($('#receivedList'), state.received, { received: true }, 'Send files or text from your phone.');
  renderList($('#sharedList'), state.outgoing, { shared: true }, '');
}

async function shareText() {
  const input = $('#outgoingText');
  const text = input.value.trim();
  if (!text) return;
  currentState = await window.fylshare.addOutgoingText(text);
  input.value = '';
  render(currentState);
}

async function addFiles() {
  currentState = await window.fylshare.addOutgoingFiles();
  render(currentState);
}

async function addDroppedFiles(fileList) {
  const paths = [];
  for (const file of fileList) {
    const filePath = await window.fylshare.getPathForFile(file);
    if (filePath) paths.push(filePath);
  }
  if (!paths.length) return;
  currentState = await window.fylshare.addOutgoingDroppedFiles(paths);
  render(currentState);
}

function bindDrop() {
  const zone = $('#dropZone');

  zone.addEventListener('dragover', (event) => {
    event.preventDefault();
    zone.classList.add('dragging');
  });

  zone.addEventListener('dragleave', (event) => {
    if (!zone.contains(event.relatedTarget)) zone.classList.remove('dragging');
  });

  zone.addEventListener('drop', async (event) => {
    event.preventDefault();
    zone.classList.remove('dragging');
    await addDroppedFiles(event.dataTransfer.files);
  });
}

function bind() {
  $('#addFilesBtn').addEventListener('click', addFiles);
  $('#shareTextBtn').addEventListener('click', shareText);
  bindDrop();
  window.fylshare.onState(render);
}

bind();
window.fylshare.getState().then(render);
