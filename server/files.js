// Read-only file browser for the band's HDD folder on violet.
// Listing requires the normal band Bearer session; raw/thumbnail URLs use
// short-lived HMAC signatures so <img>/<video>/<a download> can load them
// without putting the session token in URLs.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { AppError } from './store.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const THUMB_SCRIPT = path.join(HERE, 'thumb.py');
export const DEFAULT_FILES_ROOT = '/home/xkz/nas/data/hdd/00数据备份/霓虹折叠 Backup';
const PYTHON_BIN = process.env.PYTHON || (process.platform === 'win32' ? 'python' : '/usr/bin/python3');
const THUMB_SIZE = 480;

const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif']);
const VIDEO_EXT = new Set(['mp4', 'webm', 'mov', 'm4v', 'mkv']);
const AUDIO_EXT = new Set(['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus']);
const TEXT_EXT = new Set(['txt', 'md', 'json', 'csv', 'tsv', 'log', 'xml', 'yaml', 'yml', 'ini', 'conf', 'srt', 'lrc']);
const DESIGN_EXT = new Set(['psd', 'psb', 'ai', 'eps', 'aep', 'aepx', 'ase', 'aseprite', 'fig', 'sketch', 'xcf', 'cdr', 'indd', 'blend', 'c4d', 'max', 'ma', 'mb']);
const DOC_EXT = new Set(['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'pages', 'numbers', 'key']);
const ARCHIVE_EXT = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz']);
const THUMB_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif']);

const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', avif: 'image/avif',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4', mkv: 'video/x-matroska',
  mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg',
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', json: 'text/plain; charset=utf-8', csv: 'text/plain; charset=utf-8',
  tsv: 'text/plain; charset=utf-8', log: 'text/plain; charset=utf-8', xml: 'text/plain; charset=utf-8', yaml: 'text/plain; charset=utf-8',
  yml: 'text/plain; charset=utf-8', ini: 'text/plain; charset=utf-8', conf: 'text/plain; charset=utf-8', srt: 'text/plain; charset=utf-8', lrc: 'text/plain; charset=utf-8',
};

export function fileKind(ext) {
  if (IMAGE_EXT.has(ext)) return 'image';
  if (VIDEO_EXT.has(ext)) return 'video';
  if (AUDIO_EXT.has(ext)) return 'audio';
  if (ext === 'pdf') return 'pdf';
  if (TEXT_EXT.has(ext)) return 'text';
  if (DESIGN_EXT.has(ext)) return 'design';
  if (DOC_EXT.has(ext)) return 'doc';
  if (ARCHIVE_EXT.has(ext)) return 'archive';
  return 'other';
}

export async function filesRoot(env) {
  let base = String(env.FILES_ROOT || DEFAULT_FILES_ROOT).trim();
  if (base.length >= 2 && ((base.startsWith('"') && base.endsWith('"')) || (base.startsWith("'") && base.endsWith("'")))) base = base.slice(1, -1);
  try { return await fsp.realpath(base); }
  catch { throw new AppError('资料目录不可用：violet 的 HDD 可能未挂载，请稍后重试。', 503); }
}

export function normalizeRel(rel) {
  if (rel == null || rel === '') return '';
  if (typeof rel !== 'string' || rel.length > 1500 || rel.includes('\0')) throw new AppError('路径无效', 400);
  const raw = rel.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');
  if (!raw) return '';
  const parts = raw.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || /[\x00-\x1f]/.test(part)) throw new AppError('路径无效', 400);
  }
  return parts.join('/');
}

async function safeTarget(root, rel) {
  const clean = normalizeRel(rel);
  const candidate = clean ? path.join(root, ...clean.split('/')) : root;
  let real;
  try { real = await fsp.realpath(candidate); }
  catch { throw new AppError('文件或文件夹不存在', 404); }
  if (real !== root && !real.startsWith(root + path.sep)) throw new AppError('路径无效', 400);
  return { clean, target: real };
}

export async function listFiles(env, rel, sign) {
  const root = await filesRoot(env);
  const { clean, target } = await safeTarget(root, rel);
  const stat = await fsp.stat(target);
  if (!stat.isDirectory()) throw new AppError('不是文件夹', 400);
  const dirents = await fsp.readdir(target, { withFileTypes: true });
  const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
  const entries = [];
  for (const dirent of dirents) {
    if (dirent.name.startsWith('.') || dirent.name.startsWith('~$')) continue;
    const full = path.join(target, dirent.name);
    let real;
    try { real = await fsp.realpath(full); } catch { continue; }
    if (real !== root && !real.startsWith(root + path.sep)) continue;
    let st;
    try { st = await fsp.stat(real); } catch { continue; }
    const entryRel = clean ? `${clean}/${dirent.name}` : dirent.name;
    if (st.isDirectory()) {
      let count = null;
      try { count = await countVisible(root, real); } catch {}
      entries.push({ name: dirent.name, path: entryRel, type: 'dir', count, mtime: Math.round(st.mtimeMs) });
    } else if (st.isFile()) {
      const ext = path.extname(dirent.name).slice(1).toLowerCase();
      entries.push({
        name: dirent.name, path: entryRel, type: 'file', size: st.size, mtime: Math.round(st.mtimeMs),
        ext, kind: fileKind(ext), sig: await sign(entryRel),
      });
    }
  }
  entries.sort((a, b) => (a.type === b.type ? 0 : a.type === 'dir' ? -1 : 1) || collator.compare(a.name, b.name));
  const parts = clean ? clean.split('/') : [];
  return {
    path: clean,
    breadcrumb: [{ name: '资料', path: '' }, ...parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join('/') }))],
    entries,
  };
}

async function countVisible(root, dir) {
  const dirents = await fsp.readdir(dir, { withFileTypes: true });
  let count = 0;
  for (const d of dirents) {
    if (d.name.startsWith('.') || d.name.startsWith('~$')) continue;
    let real;
    try { real = await fsp.realpath(path.join(dir, d.name)); } catch { continue; }
    if (real !== root && !real.startsWith(root + path.sep)) continue;
    try { const st = await fsp.stat(real); if (st.isFile() || st.isDirectory()) count++; } catch {}
  }
  return count;
}

function contentDisposition(kind, fileName) {
  return `${kind}; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

export async function sendRawFile(env, req, res, rel, download, cors) {
  const root = await filesRoot(env);
  const { clean, target } = await safeTarget(root, rel);
  const stat = await fsp.stat(target);
  if (!stat.isFile()) throw new AppError('文件不存在', 404);
  const alias = clean || path.basename(target);
  const ext = path.extname(alias).slice(1).toLowerCase();
  const kind = fileKind(ext);
  const inline = !download && ['image', 'video', 'audio', 'pdf', 'text'].includes(kind);
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', path.basename(alias)),
    ...cors,
  };
  const size = stat.size;
  if (size === 0) {
    res.writeHead(200, { ...headers, 'Content-Length': 0 });
    return res.end();
  }
  let start = 0, end = size - 1, status = 200;
  const range = req.headers.range;
  // Multi-range requests are ignored (serve the full representation, per RFC 9110).
  if (range && typeof range === 'string' && !range.includes(',')) {
    const m = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
    const badRange = () => {
      res.writeHead(416, { ...headers, 'Cache-Control': 'no-store', 'Content-Length': 0, 'Content-Range': `bytes */${size}` });
      res.end();
    };
    if (!m || (m[1] === '' && m[2] === '')) return badRange();
    if (m[1] === '') {
      const suffix = Number(m[2]);
      if (!Number.isFinite(suffix) || suffix <= 0) return badRange();
      start = Math.max(0, size - suffix);
    } else {
      start = Number(m[1]);
      end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return badRange();
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = end - start + 1;
  res.writeHead(status, headers);
  const stream = fs.createReadStream(target, { start, end });
  stream.on('error', () => { try { res.destroy(); } catch {} });
  stream.pipe(res);
}

let thumbActive = 0; const thumbWaiters = [];
async function withThumbSlot(task) {
  if (thumbActive >= 2) await new Promise(resolve => thumbWaiters.push(resolve));
  thumbActive++;
  try { return await task(); }
  finally { thumbActive--; const next = thumbWaiters.shift(); if (next) next(); }
}

export async function sendThumbFile(env, req, res, rel, cors, size = THUMB_SIZE) {
  let width = Number(size);
  if (!Number.isFinite(width)) width = THUMB_SIZE;
  width = Math.max(240, Math.min(1600, Math.round(width)));
  const root = await filesRoot(env);
  const { clean, target } = await safeTarget(root, rel);
  const stat = await fsp.stat(target);
  if (!stat.isFile() || stat.size === 0 || stat.size > 80 * 1024 * 1024) throw new AppError('无法生成缩略图', 404);
  const alias = clean || path.basename(target);
  const ext = path.extname(alias).slice(1).toLowerCase();
  if (!THUMB_EXT.has(ext)) throw new AppError('此文件没有缩略图', 404);
  const thumbDir = env.THUMB_DIR || path.join(HERE, '..', 'data', 'thumbs');
  await fsp.mkdir(thumbDir, { recursive: true });
  const key = crypto.createHash('sha256').update(`${root}\n${clean}\n${stat.size}\n${Math.round(stat.mtimeMs)}\n${width}\nv2`).digest('hex').slice(0, 32);
  const out = path.join(thumbDir, key + '.jpg');
  let ready = false;
  try { const s = await fsp.stat(out); ready = s.size > 0; } catch {}
  if (!ready) {
    const tmp = `${out}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp.jpg`;
    try {
      await withThumbSlot(() => new Promise((resolve, reject) => {
        const child = spawn(PYTHON_BIN, [THUMB_SCRIPT, target, tmp, String(width)], { stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} reject(new Error('缩略图生成超时')); }, 25000);
        child.stderr.on('data', d => { stderr = (stderr + d).slice(-500); });
        child.on('error', e => { clearTimeout(timer); reject(e); });
        child.on('close', code => { clearTimeout(timer); if (code === 0) resolve(); else reject(new Error(`thumb exit ${code}: ${stderr}`)); });
      }));
      try { await fsp.rename(tmp, out); }
      catch { try { await fsp.unlink(tmp); } catch {} }
    } catch (error) {
      try { await fsp.unlink(tmp); } catch {}
      console.error('Setroom thumbnail failed:', clean, error?.message || error);
      throw new AppError('缩略图生成失败', 404);
    }
  }
  const data = await fsp.readFile(out);
  res.writeHead(200, {
    'Content-Type': 'image/jpeg', 'Content-Length': data.length,
    'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', ...cors,
  });
  res.end(data);
}
