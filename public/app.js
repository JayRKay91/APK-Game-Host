const CHUNK_SIZE = 20 * 1024 * 1024; // 20 MB chunks stay safely below Cloudflare's 100 MB cap

const toggleAdminBtn = document.getElementById('toggleAdminBtn');
const adminPanel = document.getElementById('adminPanel');
const loginBox = document.getElementById('loginBox');
const adminPasswordInput = document.getElementById('adminPasswordInput');
const unlockBtn = document.getElementById('unlockBtn');
const lockBtn = document.getElementById('lockBtn');
const authStatus = document.getElementById('authStatus');
const uploadForm = document.getElementById('uploadForm');
const apkFileInput = document.getElementById('apkFileInput');
const iconFileInput = document.getElementById('iconFileInput');
const iconPreview = document.getElementById('iconPreview');
const editIconInput = document.getElementById('editIconInput');
const titleInput = document.getElementById('titleInput');
const versionInput = document.getElementById('versionInput');
const descInput = document.getElementById('descInput');
const uploadBtn = document.getElementById('uploadBtn');
const uploadStatus = document.getElementById('uploadStatus');
const progressWrap = document.getElementById('progressWrap');
const progressBar = document.getElementById('progressBar');
const gamesGrid = document.getElementById('gamesGrid');
const emptyState = document.getElementById('emptyState');

let adminPassword = sessionStorage.getItem('apkHubPass') || '';
let iconTargetGameId = null;

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function setStatus(el, msg, type = '') {
  el.textContent = msg;
  el.className = `status-text ${type}`.trim();
}

function clearIconPreview() {
  if (iconPreview.dataset.url) {
    URL.revokeObjectURL(iconPreview.dataset.url);
    delete iconPreview.dataset.url;
  }
  iconPreview.src = '';
  iconPreview.classList.add('hidden');
}

function updateAdminUI() {
  const unlocked = Boolean(adminPassword);
  loginBox.classList.toggle('hidden', unlocked);
  uploadForm.classList.toggle('hidden', !unlocked);
  renderGames();
}

let cachedGames = [];

async function loadGames() {
  const res = await fetch('/api/games');
  cachedGames = await res.json();
  renderGames();
}

async function uploadIcon(gameId, file) {
  const res = await fetch(`/api/games/${encodeURIComponent(gameId)}/icon`, {
    method: 'POST',
    headers: {
      'Content-Type': file.type,
      'x-admin-password': adminPassword
    },
    body: file
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Failed to upload game icon.');
  }
}

function renderGames() {
  gamesGrid.innerHTML = '';
  emptyState.classList.toggle('hidden', cachedGames.length > 0);

  for (const game of cachedGames) {
    const card = document.createElement('article');
    card.className = 'game-card';

    const info = document.createElement('div');
    const header = document.createElement('div');
    header.className = 'card-header';

    if (game.iconFile) {
      const iconImg = document.createElement('img');
      iconImg.className = 'game-icon';
      iconImg.src = `/icons/${encodeURIComponent(game.iconFile)}`;
      iconImg.alt = `${game.title} icon`;
      header.appendChild(iconImg);
    } else {
      const fallback = document.createElement('div');
      fallback.className = 'game-icon-fallback';
      fallback.textContent = (game.title || '?').trim().charAt(0).toUpperCase();
      header.appendChild(fallback);
    }

    const headerText = document.createElement('div');
    headerText.className = 'card-header-text';

    const top = document.createElement('div');
    top.className = 'card-top';

    const title = document.createElement('h3');
    title.className = 'game-title';
    title.textContent = game.title;
    top.appendChild(title);

    if (game.version) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = `v${game.version}`;
      top.appendChild(badge);
    }

    const meta = document.createElement('p');
    meta.className = 'game-meta';
    const dateStr = new Date(game.uploadedAt).toLocaleDateString();
    meta.textContent = `${formatBytes(game.size)} • ${game.downloadName} • ${dateStr}`;

    headerText.appendChild(top);
    headerText.appendChild(meta);
    header.appendChild(headerText);
    info.appendChild(header);

    if (game.description) {
      const desc = document.createElement('p');
      desc.className = 'game-desc';
      desc.textContent = game.description;
      info.appendChild(desc);
    }

    const actions = document.createElement('div');
    actions.className = 'card-actions';

    const dlLink = document.createElement('a');
    dlLink.className = 'btn btn-download';
    dlLink.href = `/download/${encodeURIComponent(game.id)}`;
    dlLink.textContent = 'Download APK';
    actions.appendChild(dlLink);

    if (adminPassword) {
      const adminRow = document.createElement('div');
      adminRow.className = 'admin-card-actions';

      const iconBtn = document.createElement('button');
      iconBtn.className = 'btn btn-secondary btn-small';
      iconBtn.type = 'button';
      iconBtn.textContent = game.iconFile ? 'Change Icon' : 'Set Icon';
      iconBtn.addEventListener('click', () => {
        iconTargetGameId = game.id;
        editIconInput.value = '';
        editIconInput.click();
      });

      const delBtn = document.createElement('button');
      delBtn.className = 'btn btn-danger btn-small';
      delBtn.type = 'button';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', () => deleteGame(game.id, game.title));

      adminRow.appendChild(iconBtn);
      adminRow.appendChild(delBtn);
      actions.appendChild(adminRow);
    }

    card.appendChild(info);
    card.appendChild(actions);
    gamesGrid.appendChild(card);
  }
}

async function deleteGame(id, title) {
  if (!confirm(`Delete "${title}"?`)) return;
  const res = await fetch(`/api/games/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { 'x-admin-password': adminPassword }
  });
  if (res.ok) {
    await loadGames();
  } else {
    const err = await res.json().catch(() => ({}));
    alert(err.error || 'Failed to delete APK.');
  }
}

toggleAdminBtn.addEventListener('click', () => {
  adminPanel.classList.toggle('hidden');
});

unlockBtn.addEventListener('click', async () => {
  const pass = adminPasswordInput.value;
  if (!pass) return;
  setStatus(authStatus, 'Checking...');
  const res = await fetch('/api/auth/verify', {
    method: 'POST',
    headers: { 'x-admin-password': pass }
  });
  if (res.ok) {
    adminPassword = pass;
    sessionStorage.setItem('apkHubPass', pass);
    adminPasswordInput.value = '';
    setStatus(authStatus, '');
    updateAdminUI();
  } else {
    const err = await res.json().catch(() => ({}));
    setStatus(authStatus, err.error || 'Incorrect password.', 'error');
  }
});

lockBtn.addEventListener('click', () => {
  adminPassword = '';
  sessionStorage.removeItem('apkHubPass');
  updateAdminUI();
});

apkFileInput.addEventListener('change', () => {
  const file = apkFileInput.files[0];
  if (file && !titleInput.value.trim()) {
    titleInput.value = file.name.replace(/\.apk$/i, '').replace(/[_-]+/g, ' ');
  }
});

iconFileInput.addEventListener('change', () => {
  clearIconPreview();
  const file = iconFileInput.files[0];
  if (file) {
    const url = URL.createObjectURL(file);
    iconPreview.dataset.url = url;
    iconPreview.src = url;
    iconPreview.classList.remove('hidden');
  }
});

editIconInput.addEventListener('change', async () => {
  const file = editIconInput.files[0];
  const gameId = iconTargetGameId;
  iconTargetGameId = null;
  if (!file || !gameId) return;

  try {
    await uploadIcon(gameId, file);
    await loadGames();
  } catch (err) {
    alert(err.message);
  }
});

uploadForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const file = apkFileInput.files[0];
  const iconFile = iconFileInput.files[0];
  if (!file) return;

  const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
  uploadBtn.disabled = true;
  progressWrap.classList.remove('hidden');
  progressBar.style.width = '0%';
  setStatus(uploadStatus, 'Starting upload...');

  try {
    const initRes = await fetch('/api/upload/init', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-admin-password': adminPassword
      },
      body: JSON.stringify({
        filename: file.name,
        title: titleInput.value.trim(),
        version: versionInput.value.trim(),
        description: descInput.value.trim(),
        totalSize: file.size,
        totalChunks
      })
    });

    const initData = await initRes.json();
    if (!initRes.ok) throw new Error(initData.error || 'Failed to start upload.');

    for (let i = 0; i < totalChunks; i++) {
      const start = i * CHUNK_SIZE;
      const end = Math.min(start + CHUNK_SIZE, file.size);
      const chunk = file.slice(start, end);

      setStatus(uploadStatus, `Uploading chunk ${i + 1} of ${totalChunks}...`);
      const chunkRes = await fetch(`/api/upload/chunk/${initData.uploadId}/${i}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'x-admin-password': adminPassword
        },
        body: chunk
      });

      if (!chunkRes.ok) {
        const err = await chunkRes.json().catch(() => ({}));
        throw new Error(err.error || `Failed on chunk ${i + 1}.`);
      }

      const pct = Math.round(((i + 1) / totalChunks) * 100);
      progressBar.style.width = `${pct}%`;
    }

    setStatus(uploadStatus, 'Finalizing APK...');
    const doneRes = await fetch(`/api/upload/complete/${initData.uploadId}`, {
      method: 'POST',
      headers: { 'x-admin-password': adminPassword }
    });
    const newGame = await doneRes.json().catch(() => ({}));
    if (!doneRes.ok) {
      throw new Error(newGame.error || 'Failed to finalize upload.');
    }

    if (iconFile && newGame.id) {
      setStatus(uploadStatus, 'Uploading game icon...');
      try {
        await uploadIcon(newGame.id, iconFile);
      } catch (iconErr) {
        uploadForm.reset();
        clearIconPreview();
        await loadGames();
        throw new Error(`APK uploaded, but icon failed: ${iconErr.message}`);
      }
    }

    uploadForm.reset();
    clearIconPreview();
    setStatus(uploadStatus, 'Upload complete!', 'ok');
    await loadGames();
  } catch (err) {
    setStatus(uploadStatus, err.message, 'error');
  } finally {
    uploadBtn.disabled = false;
  }
});

updateAdminUI();
loadGames();
