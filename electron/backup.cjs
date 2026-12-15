// Backups of the local database: gzip-compressed newline-delimited JSON files in
// Documents/Medical Store POS Backups. The web app streams the rows in chunks (so a big shop
// never builds one huge string) and reads them back the same way when restoring.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { app, shell } = require('electron');

const FOLDER = 'Medical Store POS Backups';
const KEEP_PER_KIND = 14;
const FILE_RE = /^backup-(\d{4}-\d{2}-\d{2}_\d{6})-([a-z-]{1,24})\.ndjson\.gz$/;

function backupDir() {
  const dir = path.join(app.getPath('documents'), FOLDER);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const pad = (n) => String(n).padStart(2, '0');
function stamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

const writers = new Map(); // id -> { gz, out, tmp, final, kind }
const readers = new Map(); // id -> { lines iterator state }
let nextId = 1;

function begin(kind) {
  const safeKind = /^[a-z-]{1,24}$/.test(String(kind)) ? String(kind) : 'manual';
  const dir = backupDir();
  const final = path.join(dir, `backup-${stamp()}-${safeKind}.ndjson.gz`);
  const tmp = final + '.part';
  const out = fs.createWriteStream(tmp);
  const gz = zlib.createGzip({ level: 6 });
  gz.pipe(out);
  const id = nextId++;
  writers.set(id, { gz, out, tmp, final, kind: safeKind, failed: null });
  out.on('error', (e) => { const w = writers.get(id); if (w) w.failed = e; });
  gz.on('error', (e) => { const w = writers.get(id); if (w) w.failed = e; });
  return id;
}

function chunk(id, text) {
  const w = writers.get(id);
  if (!w) throw new Error('Backup is not open');
  if (w.failed) throw w.failed;
  if (typeof text !== 'string') throw new Error('Bad backup data');
  return new Promise((resolve, reject) => {
    const ok = w.gz.write(text, 'utf8', (err) => (err ? reject(err) : undefined));
    if (ok) resolve();
    else w.gz.once('drain', resolve);
  });
}

function prune(kind) {
  const dir = backupDir();
  const files = fs
    .readdirSync(dir)
    .filter((f) => { const m = FILE_RE.exec(f); return m && m[2] === kind; })
    .sort()
    .reverse();
  for (const f of files.slice(KEEP_PER_KIND)) {
    try { fs.unlinkSync(path.join(dir, f)); } catch { /* in use: next time */ }
  }
}

function end(id) {
  const w = writers.get(id);
  if (!w) throw new Error('Backup is not open');
  writers.delete(id);
  return new Promise((resolve, reject) => {
    w.out.once('close', () => {
      if (w.failed) { try { fs.unlinkSync(w.tmp); } catch { /* ignore */ } reject(w.failed); return; }
      fs.renameSync(w.tmp, w.final); // only a finished file gets the real name
      prune(w.kind);
      resolve({ name: path.basename(w.final), bytes: fs.statSync(w.final).size });
    });
    w.gz.end();
  });
}

function abort(id) {
  const w = writers.get(id);
  if (!w) return;
  writers.delete(id);
  w.gz.destroy();
  w.out.destroy();
  try { fs.unlinkSync(w.tmp); } catch { /* ignore */ }
}

function list() {
  const dir = backupDir();
  return fs
    .readdirSync(dir)
    .map((f) => ({ f, m: FILE_RE.exec(f) }))
    .filter((x) => x.m)
    .map(({ f, m }) => {
      const st = fs.statSync(path.join(dir, f));
      return { name: f, kind: m[2], bytes: st.size, modifiedAt: st.mtime.toISOString() };
    })
    .sort((a, b) => (a.name < b.name ? 1 : -1));
}

// Reading: the file is decompressed as a stream and handed out in groups of lines.
function openRead(name) {
  if (!FILE_RE.test(String(name))) throw new Error('Not a backup file');
  const file = path.join(backupDir(), name);
  const stream = fs.createReadStream(file).pipe(zlib.createGunzip());
  const id = nextId++;
  const state = { stream, buffer: '', done: false, error: null, waiting: null };
  stream.setEncoding('utf8');
  stream.on('data', (d) => { state.buffer += d; stream.pause(); wake(state); });
  stream.on('end', () => { state.done = true; wake(state); });
  stream.on('error', (e) => { state.error = e; wake(state); });
  stream.pause();
  readers.set(id, state);
  return id;
}

function wake(state) {
  if (state.waiting) { const w = state.waiting; state.waiting = null; w(); }
}

async function readLines(id, maxLines = 2000) {
  const state = readers.get(id);
  if (!state) throw new Error('Backup is not open');
  const lines = [];
  while (lines.length < maxLines) {
    const nl = state.buffer.indexOf('\n');
    if (nl >= 0) {
      const line = state.buffer.slice(0, nl);
      state.buffer = state.buffer.slice(nl + 1);
      if (line) lines.push(line);
      continue;
    }
    if (state.error) { readers.delete(id); throw state.error; }
    if (state.done) {
      if (state.buffer) { lines.push(state.buffer); state.buffer = ''; }
      readers.delete(id);
      return { lines, done: true };
    }
    await new Promise((resolve) => { state.waiting = resolve; state.stream.resume(); });
  }
  return { lines, done: false };
}

function closeRead(id) {
  const state = readers.get(id);
  if (state) { state.stream.destroy(); readers.delete(id); }
}

function openFolder() {
  return shell.openPath(backupDir());
}

module.exports = { begin, chunk, end, abort, list, openRead, readLines, closeRead, openFolder, backupDir };
