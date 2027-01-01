// Setroom single-band backend for violet (Node 24 + node:sqlite).
// API only: the static frontend lives in docs/ on GitHub Pages (endfield.localhost.cc).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDatabase, migrate } from './sqlite.js';
import { AppError, Store, stateOf, backupOf, object, publicLiveOf } from './store.js';
import { requireConfigured, login, session, refreshSession, digest, signFilePath, verifyFilePath } from './auth.js';
import { listFiles, sendRawFile, sendThumbFile, DEFAULT_FILES_ROOT } from './files.js';

const APP_TOKEN = 'setroom-web';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION = path.join(HERE, '..', 'migrations', '0001_init.sql');
const DEFAULT_ORIGINS = [
  'https://endfield.localhost.cc',
  'https://genshin.localhost.cc',
  'http://localhost:8080', 'http://127.0.0.1:8080',
  'http://localhost:4173', 'http://127.0.0.1:4173',
];

export function makeEnv(overrides = {}) {
  const configured = String(overrides.ALLOWED_ORIGINS || process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  return {
    DB: overrides.DB,
    BAND_KEY: overrides.BAND_KEY ?? process.env.BAND_KEY,
    AUTH_SECRET: overrides.AUTH_SECRET ?? process.env.AUTH_SECRET,
    FILES_ROOT: overrides.FILES_ROOT ?? process.env.FILES_ROOT ?? DEFAULT_FILES_ROOT,
    THUMB_DIR: overrides.THUMB_DIR ?? process.env.THUMB_DIR,
    allowedOrigins: configured.length ? configured : DEFAULT_ORIGINS,
  };
}

const normalizeOrigin = value => { try { return new URL(value).origin; } catch { return ''; } };

function corsHeaders(origin, env, publicEndpoint = false) {
  if (publicEndpoint) return {'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=30'};
  if (!origin || !env.allowedOrigins.includes(origin)) return origin ? {'Vary': 'Origin'} : {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Vary': 'Origin',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-App-Token, X-Data-Generation, Range',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Max-Age': '86400',
    'Access-Control-Expose-Headers': 'Content-Disposition',
  };
}

function sendJson(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...headers,
  });
  res.end(body);
}

async function bodyJson(req) {
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new AppError('请求格式应为 JSON', 415);
  const max = 2 * 1024 * 1024;
  if (Number(req.headers['content-length']) > max) throw new AppError('文件不能超过 2 MB', 413);
  const chunks = []; let size = 0, exceeded = false, drained = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) {
      if (!exceeded) { exceeded = true; chunks.length = 0; }
      drained += chunk.length;
      if (drained > 512 * 1024) { req.pause(); const error = new AppError('文件不能超过 2 MB', 413); error.close = true; throw error; }
      continue;
    }
    chunks.push(chunk);
  }
  if (exceeded) { const error = new AppError('文件不能超过 2 MB', 413); error.close = true; throw error; }
  try { return object(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
  catch (error) { if (error instanceof AppError) throw error; throw new AppError('无法读取 JSON 文件'); }
}

function clientIp(req) {
  // Trust the right-most entry (added by the nearest proxy, i.e. Tailscale Funnel);
  // never the left-most value, which clients can spoof freely.
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean).at(-1);
  return forwarded || req.socket.remoteAddress || 'local';
}

export async function rateLimit(env, req, kind, limit, seconds) {
  const now = Math.floor(Date.now()/1000), window = Math.floor(now/seconds);
  const bucket = `${kind}:${window}:${await digest(clientIp(req))}`;
  const result = await env.DB.batch([
    env.DB.prepare('DELETE FROM request_limits WHERE expires<?').bind(now),
    env.DB.prepare('INSERT INTO request_limits VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET hits=hits+1 RETURNING hits').bind(bucket,(window+1)*seconds),
  ]);
  if (result[1].results[0].hits > limit) throw new AppError('操作过于频繁，请稍后再试', 429);
}

export function createRequestListener(env) {
  const store = new Store(env.DB);
  return async function handle(req, res) {
    const origin = req.headers.origin ? normalizeOrigin(req.headers.origin) : '';
    let pathname;
    try { pathname = new URL(req.url, 'http://localhost').pathname; }
    catch { return sendJson(res, 400, {error: '请求无效'}); }
    // Tailscale Funnel mounts this app at /setroom; some versions strip the prefix, some don't.
    if (pathname === '/setroom' || pathname === '/setroom/') pathname = '/';
    else if (pathname.startsWith('/setroom/')) pathname = pathname.slice('/setroom'.length);
    const publicEndpoint = pathname === '/api/public/live';
    const cors = corsHeaders(origin, env, publicEndpoint);
    try {
      if (req.method === 'OPTIONS') {
        const pre = corsHeaders(origin, env, publicEndpoint);
        res.writeHead(204, {
          ...pre,
          'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-App-Token, X-Data-Generation, Range',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Max-Age': '86400',
        });
        return res.end();
      }
      if (!['GET', 'POST'].includes(req.method)) return sendJson(res, 405, {error: '请求方法无效'}, cors);
      if (req.method === 'POST' && req.headers['x-app-token'] !== APP_TOKEN) throw new AppError('请求来源无效', 403);
      if (req.method === 'POST' && origin && !env.allowedOrigins.includes(origin)) throw new AppError('请求来源无效', 403);
      if (req.method === 'GET' && pathname === '/api/health') return sendJson(res, 200, {ok: true, service: 'setroom'}, {...cors, 'Cache-Control': 'no-cache'});
      if (req.method === 'GET' && publicEndpoint) return sendJson(res, 200, publicLiveOf(await store.read()), cors);
      requireConfigured(env);
      if (!env.DB) throw new AppError('数据库尚未绑定', 503);
      if (req.method === 'GET' && (pathname === '/api/files/raw' || pathname === '/api/files/thumb')) {
        const params = new URL(req.url, 'http://localhost').searchParams;
        const rel = params.get('path') || '';
        const sig = params.get('sig') || '';
        if (!verifyFilePath(env, rel, sig)) throw new AppError('文件链接已失效，请刷新资料列表后重试。', 403);
        if (pathname === '/api/files/thumb') { await sendThumbFile(env, req, res, rel, cors, Number(params.get('w')) || 480); return; }
        await sendRawFile(env, req, res, rel, params.get('dl') === '1', cors); return;
      }
      if (req.method === 'POST' && pathname === '/api/login') {
        await rateLimit(env, req, 'login', 30, 900);
        const result = await login(env, await bodyJson(req));
        return sendJson(res, 200, {ok: true, ...result}, cors);
      }
      const user = await session({headers: new Headers(req.headers)}, env);
      if (!user) throw new AppError('登录已过期，请重新登录。', 401);
      if (req.method === 'GET' && pathname === '/api/files') {
        const rel = new URL(req.url, 'http://localhost').searchParams.get('path') || '';
        const listing = await listFiles(env, rel, relPath => signFilePath(env, relPath));
        return sendJson(res, 200, listing, cors);
      }
      if (req.method === 'GET' && pathname === '/api/state') return sendJson(res, 200, stateOf(await store.read()), cors);
      if (req.method !== 'POST') throw new AppError('页面不存在', 404);
      const data = await bodyJson(req);
      if (pathname === '/api/logout') return sendJson(res, 200, {ok: true}, cors);
      if (pathname === '/api/refresh') return sendJson(res, 200, {ok: true, ...(await refreshSession(env, user))}, cors);
      if (pathname === '/api/backup') {
        const payload = backupOf(await store.read());
        return sendJson(res, 200, payload, {...cors, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('乐队曲库备份_' + payload.exported_at.slice(0,10) + '.json')}`});
      }
      if (pathname.startsWith('/api/export/')) {
        const raw = await store.read(); store.check(raw, data); const state = stateOf(raw);
        if (pathname === '/api/export/wishlist' || pathname === '/api/export/songs') {
          const wishes = pathname === '/api/export/wishlist';
          let songs = wishes ? state.wishlist : state.songs;
          if (data.ids != null) {
            if (!Array.isArray(data.ids) || !data.ids.every(id => typeof id === 'string') || new Set(data.ids).size !== data.ids.length) throw new AppError('导出范围无效');
            const byId = new Map(songs.map(s => [s.id, s])); songs = data.ids.map(id => byId.get(id));
            if (songs.some(s => !s)) throw new AppError('曲库已更新，请刷新后重新导出', 409);
          }
          return sendJson(res, 200, {kind: wishes ? 'wishlist' : 'songs', songs, members: state.members, scope: data.ids == null ? '全部曲目' : '当前筛选结果'}, cors);
        }
        const match = /^\/api\/export\/performances\/([a-zA-Z0-9_-]+)$/.exec(pathname);
        if (match) {
          const event = state.performances.find(e => e.id === match[1]);
          if (!event) throw new AppError('演出不存在，请刷新页面', 409);
          return sendJson(res, 200, {kind: 'performance', event}, cors);
        }
        throw new AppError('页面不存在', 404);
      }
      if (pathname === '/api/backup/previous') {
        const saved = await env.DB.prepare('SELECT payload FROM restore_backup WHERE id=1').first();
        if (!saved) throw new AppError('还没有恢复前的备份');
        return sendJson(res, 200, JSON.parse(saved.payload), {...cors, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('恢复前备份.json')}`});
      }
      if (pathname === '/api/restore') {
        await store.restore(data, req.headers['x-data-generation']);
        return sendJson(res, 200, {ok: true}, cors);
      }
      const move = /^\/api\/wishlist\/([a-zA-Z0-9_-]+)\/move-to-songs$/.exec(pathname);
      if (move) return sendJson(res, 200, {id: await store.moveWishToSongs(move[1], data)}, cors);
      const match = /^\/api\/(songs|performances|wishlist|schedule)(?:\/([a-zA-Z0-9_-]+)(\/delete)?)?$/.exec(pathname);
      if (match) {
        const [, kind, id, deletion] = match;
        if (deletion) { await store.delete(kind, id, data); return sendJson(res, 200, {ok: true}, cors); }
        const savedId = kind === 'wishlist' ? await store.saveWish(data, id) : kind === 'songs' ? await store.saveSong(data, id) : kind === 'schedule' ? await store.saveSchedule(data, id) : await store.savePerformance(data, id);
        return sendJson(res, 200, {id: savedId}, cors);
      }
      throw new AppError('操作不存在', 404);
    } catch (error) {
      if (error instanceof AppError) return sendJson(res, error.status, {error: error.message}, error.close ? {...cors, 'Connection': 'close'} : cors);
      console.error('Setroom request failed:', pathname, error?.message || error);
      return sendJson(res, 500, {error: '操作未完成，请稍后重试。'}, cors);
    }
  };
}

export function createServer(env) {
  return http.createServer(createRequestListener(env));
}

function main() {
  const dbPath = process.env.DB_PATH || path.join(HERE, '..', 'data', 'setroom.sqlite');
  fs.mkdirSync(path.dirname(dbPath), {recursive: true});
  const db = openDatabase(dbPath);
  const fresh = migrate(db, MIGRATION);
  const env = makeEnv({DB: db});
  const port = Number(process.env.PORT) || 8790;
  const server = createServer(env);
  server.listen(port, '127.0.0.1', () => {
    console.log(`[setroom] listening on 127.0.0.1:${port} db=${dbPath}${fresh ? ' (initialized)' : ''}`);
  });
  const stop = () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(1), 2000).unref(); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
