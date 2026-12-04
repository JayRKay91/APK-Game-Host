const express = require('express');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

// Load .env variables without requiring extra packages
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx > 0) {
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '');
      if (!process.env[key]) process.env[key] = val;
    }
  }
}

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const MAX_APK_SIZE = 250 * 1024 * 1024; // 250 MB safety cap

const UPLOAD_DIR = path.join(__dirname, 'uploads');
const ICON_DIR = path.join(UPLOAD_DIR, 'icons');
const TEMP_DIR = path.join(UPLOAD_DIR, '.tmp');
const META_FILE = path.join(UPLOAD_DIR, 'games.json');

const ALLOWED_ICON_TYPES = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp'
};

fs.mkdirSync(TEMP_DIR, { recursive: true });
fs.mkdirSync(ICON_DIR, { recursive: true });
if (!fs.existsSync(META_FILE)) {
  fs.writeFileSync(META_FILE, '[]', 'utf8');
}
// Clear any incomplete uploads left over from a restart
for (const f of fs.readdirSync(TEMP_DIR)) {
  fs.rmSync(path.join(TEMP_DIR, f), { force: true });
}

const pendingUploads = new Map();

function sanitizeApkName(name) {
  const base = path.basename(String(name || 'game.apk')).replace(/[^a-zA-Z0-9._-]/g, '_');
  return base.toLowerCase().endsWith('.apk') ? base : `${base}.apk`;
}

function requireAdmin(req, res, next) {
  if (!ADMIN_PASSWORD) {
    return res.status(500).json({ error: 'ADMIN_PASSWORD is not configured in .env.' });
  }
  const provided = req.get('x-admin-password') || '';
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(ADMIN_PASSWORD, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: 'Invalid admin password.' });
  }
  next();
}

async function readGames() {
  try {
    const raw = await fsp.readFile(META_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeGames(games) {
  const tmpMeta = `${META_FILE}.tmp`;
  await fsp.writeFile(tmpMeta, JSON.stringify(games, null, 2), 'utf8');
  await fsp.rename(tmpMeta, META_FILE);
}

app.use(express.static(path.join(__dirname, 'public')));

// Verify admin password
app.post('/api/auth/verify', requireAdmin, (req, res) => {
  res.json({ ok: true });
});

// List all uploaded games
app.get('/api/games', async (req, res) => {
  const games = await readGames();
  res.json(games);
});

// Step 1 of chunked upload: initialize session
app.post('/api/upload/init', express.json(), requireAdmin, (req, res) => {
  const { filename, title, version, description, totalSize, totalChunks } = req.body || {};
  if (!filename || !String(filename).toLowerCase().endsWith('.apk')) {
    return res.status(400).json({ error: 'Only .apk files are allowed.' });
  }
  if (!Number.isFinite(totalSize) || totalSize <= 0 || totalSize > MAX_APK_SIZE) {
    return res.status(400).json({ error: 'File must be between 1 byte and 250 MB.' });
  }
  if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > 50) {
    return res.status(400).json({ error: 'Invalid chunk count.' });
  }

  const uploadId = crypto.randomUUID();
  const downloadName = sanitizeApkName(filename);
  const cleanTitle = String(title || '').trim() || downloadName.replace(/\.apk$/i, '');

  pendingUploads.set(uploadId, {
    uploadId,
    tempPath: path.join(TEMP_DIR, `${uploadId}.part`),
    downloadName,
    title: cleanTitle.slice(0, 100),
    version: String(version || '').trim().slice(0, 32),
    description: String(description || '').trim().slice(0, 400),
    totalSize,
    totalChunks,
    receivedChunks: 0,
    receivedBytes: 0,
    createdAt: Date.now()
  });

  res.json({ uploadId });
});

// Step 2 of chunked upload: receive each 20 MB binary chunk
app.post(
  '/api/upload/chunk/:uploadId/:chunkIndex',
  requireAdmin,
  express.raw({ type: 'application/octet-stream', limit: '25mb' }),
  async (req, res) => {
    const session = pendingUploads.get(req.params.uploadId);
    if (!session) {
      return res.status(404).json({ error: 'Upload session not found or expired.' });
    }

    const chunkIndex = Number(req.params.chunkIndex);
    if (chunkIndex !== session.receivedChunks) {
      return res.status(400).json({ error: 'Chunk received out of order.' });
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ error: 'Empty chunk payload.' });
    }
    if (session.receivedBytes + req.body.length > MAX_APK_SIZE) {
      await fsp.rm(session.tempPath, { force: true });
      pendingUploads.delete(session.uploadId);
      return res.status(413).json({ error: 'Upload exceeds 250 MB limit.' });
    }

    await fsp.appendFile(session.tempPath, req.body);
    session.receivedChunks += 1;
    session.receivedBytes += req.body.length;

    res.json({ ok: true, receivedChunks: session.receivedChunks });
  }
);

// Step 3 of chunked upload: finalize file and save metadata
app.post('/api/upload/complete/:uploadId', requireAdmin, async (req, res) => {
  const session = pendingUploads.get(req.params.uploadId);
  if (!session) {
    return res.status(404).json({ error: 'Upload session not found.' });
  }
  if (session.receivedChunks !== session.totalChunks) {
    return res.status(400).json({ error: 'Upload is incomplete.' });
  }

  const id = crypto.randomUUID();
  const storedFile = `${id}.apk`;
  const finalPath = path.join(UPLOAD_DIR, storedFile);

  await fsp.rename(session.tempPath, finalPath);
  const stat = await fsp.stat(finalPath);
  pendingUploads.delete(session.uploadId);

  const game = {
    id,
    title: session.title,
    version: session.version,
    description: session.description,
    downloadName: session.downloadName,
    storedFile,
    iconFile: null,
    size: stat.size,
    uploadedAt: new Date().toISOString()
  };

  const games = await readGames();
  games.unshift(game);
  await writeGames(games);

  res.status(201).json(game);
});

// Upload or replace a game's icon image (PNG, JPG, or WebP up to 10 MB)
app.post(
  '/api/games/:id/icon',
  requireAdmin,
  express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: '10mb' }),
  async (req, res) => {
    const contentType = (req.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const ext = ALLOWED_ICON_TYPES[contentType];
    if (!ext) {
      return res.status(400).json({ error: 'Icon must be a PNG, JPG, or WebP image.' });
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ error: 'Empty image payload.' });
    }

    const games = await readGames();
    const game = games.find((g) => g.id === req.params.id);
    if (!game) {
      return res.status(404).json({ error: 'Game not found.' });
    }

    if (game.iconFile) {
      await fsp.rm(path.join(ICON_DIR, path.basename(game.iconFile)), { force: true });
    }

    const iconFile = `${game.id}-${Date.now()}${ext}`;
    await fsp.writeFile(path.join(ICON_DIR, iconFile), req.body);
    game.iconFile = iconFile;
    await writeGames(games);

    res.json({ ok: true, iconFile });
  }
);

// Serve game icon images
app.get('/icons/:filename', (req, res) => {
  const safeFile = path.basename(req.params.filename);
  const filePath = path.join(ICON_DIR, safeFile);
  if (!fs.existsSync(filePath)) {
    return res.status(404).send('Icon not found.');
  }
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.sendFile(filePath);
});

// Stream APK download with proper Android MIME type for Fire OS / Silk Browser
app.get('/download/:id', async (req, res) => {
  const games = await readGames();
  const game = games.find((g) => g.id === req.params.id);
  if (!game) {
    return res.status(404).send('APK not found.');
  }

  const filePath = path.join(UPLOAD_DIR, path.basename(game.storedFile));
  if (!fs.existsSync(filePath)) {
    return res.status(404).send('APK file missing on server.');
  }

  const stat = await fsp.stat(filePath);
  const safeName = sanitizeApkName(game.downloadName);

  res.setHeader('Content-Type', 'application/vnd.android.package-archive');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  res.setHeader('Content-Length', stat.size);

  fs.createReadStream(filePath).pipe(res);
});

// Delete an APK and its icon (admin only)
app.delete('/api/games/:id', requireAdmin, async (req, res) => {
  const games = await readGames();
  const idx = games.findIndex((g) => g.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Game not found.' });
  }

  const [removed] = games.splice(idx, 1);
  await fsp.rm(path.join(UPLOAD_DIR, path.basename(removed.storedFile)), { force: true });
  if (removed.iconFile) {
    await fsp.rm(path.join(ICON_DIR, path.basename(removed.iconFile)), { force: true });
  }
  await writeGames(games);

  res.json({ ok: true });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`APK Game Hub listening on http://0.0.0.0:${PORT}`);
});
