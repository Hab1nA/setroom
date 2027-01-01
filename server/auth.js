// Single-band auth: one shared band Key, Bearer token in Authorization header.
// (Upstream used a __Host cookie; the static frontend is on another origin,
// so the signed session token travels as a Bearer token instead.)
import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from './store.js';
const encoder = new TextEncoder();
export const SESSION_LIFETIME = 12 * 60 * 60;
export const REMEMBER_LIFETIME = 60 * 24 * 60 * 60;
const configured = secret => typeof secret === 'string' && secret.length > 0;
const base64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
const unbase64 = value => Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
const key = secret => crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
export async function digest(value) { return base64(await crypto.subtle.digest('SHA-256',encoder.encode(value))); }
export function requireConfigured(env) {
  if (!configured(env.BAND_KEY) || !configured(env.AUTH_SECRET) || env.AUTH_SECRET.length < 12) throw new AppError('服务端尚未配置 BAND_KEY 或 AUTH_SECRET（至少 12 位），请完成部署配置。',503);
}
async function sameSecret(a,b) {
  if (!configured(a) || typeof b !== 'string' || !b.length) return false;
  const mac=await crypto.subtle.sign('HMAC',await key(a),encoder.encode('setroom-login'));
  return crypto.subtle.verify('HMAC',await key(b),mac,encoder.encode('setroom-login'));
}
const sessionSecret = env => `${env.AUTH_SECRET}:${env.BAND_KEY}`;
async function issueToken(env, remember) {
  const lifetime = remember ? REMEMBER_LIFETIME : SESSION_LIFETIME;
  const payload=base64(encoder.encode(JSON.stringify({role:'band',remember:!!remember,expires:Math.floor(Date.now()/1000)+lifetime,nonce:crypto.randomUUID()})));
  const mac=base64(await crypto.subtle.sign('HMAC',await key(sessionSecret(env)),encoder.encode(`setroom-v2:${payload}`)));
  return {token:`${payload}.${mac}`,expiresIn:lifetime,remember:!!remember};
}
export async function login(env,data) {
  requireConfigured(env);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new AppError('请求格式无效');
  if (!await sameSecret(env.BAND_KEY,data.password)) throw new AppError('访问 Key 不正确',401);
  return issueToken(env, data.remember === true);
}
// Sliding renewal: a valid token (short-lived or remember-me) can be swapped
// for a fresh token with the same remember flag, extending its expiry.
export async function refreshSession(env, user) {
  requireConfigured(env);
  return issueToken(env, user?.remember === true);
}
export async function session(request,env) {
  const header=request.headers.get('Authorization') || '';
  const match=/^Bearer\s+(\S+)$/.exec(header);
  if (!match) return null;
  const token=match[1];
  if (!token || token.length > 1000) return null;
  try {
    const [payload,mac,...rest]=token.split('.');
    if (rest.length || !payload || !mac) return null;
    const data=JSON.parse(new TextDecoder().decode(unbase64(payload)));
    if (!Number.isSafeInteger(data.expires) || data.expires<=Date.now()/1000 || data.role!=='band') return null;
    const valid=await crypto.subtle.verify('HMAC',await key(sessionSecret(env)),unbase64(mac),encoder.encode(`setroom-v2:${payload}`));
    return valid?{role:'band',remember:data.remember===true,expires:data.expires}:null;
  } catch { return null; }
}

// Signed one-off file URLs (used by <img>/<video>/<a download> where custom
// Authorization headers are impossible). Bound to the exact relative path.
const fileSecret = env => `${env.AUTH_SECRET}:${env.BAND_KEY}:files`;
export function signFilePath(env, relPath, ttl = 12 * 60 * 60) {
  const exp = Math.floor(Date.now() / 1000) + ttl;
  const mac = createHmac('sha256', fileSecret(env)).update(`${relPath}\n${exp}`).digest('base64url');
  return `${exp}.${mac}`;
}
export function verifyFilePath(env, relPath, token) {
  if (typeof token !== 'string' || token.length > 200) return false;
  const i = token.indexOf('.');
  if (i < 1) return false;
  const expRaw = token.slice(0, i), mac = token.slice(i + 1);
  if (!/^\d{1,12}$/.test(expRaw) || !mac || mac.length > 100) return false;
  const exp = Number(expRaw);
  if (exp <= Math.floor(Date.now() / 1000)) return false;
  const expected = createHmac('sha256', fileSecret(env)).update(`${relPath}\n${exp}`).digest('base64url');
  const a = Buffer.from(mac), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
