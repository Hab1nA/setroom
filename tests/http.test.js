import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer, makeEnv} from '../server/server.mjs';
import {database, song, event} from './helpers.js';

const secrets = {BAND_KEY:'test-band-key-26', AUTH_SECRET:'test-private-pepper-26'};
const ORIGIN = 'https://endfield.localhost.cc';

async function startEnv(overrides = {}) {
  const env = makeEnv({...secrets, DB: database(), ALLOWED_ORIGINS: ORIGIN, ...overrides});
  const server = createServer(env);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {env, server, base, close: () => new Promise(resolve => server.close(resolve))};
}

function call(base, path, {data, token, origin = ORIGIN, headers = {}, method} = {}) {
  const sendBody = data !== undefined;
  return fetch(base + path, {
    method: method || (sendBody ? 'POST' : 'GET'),
    headers: {
      Origin: origin,
      ...(sendBody ? {'Content-Type': 'application/json', 'X-App-Token': 'setroom-web'} : {}),
      ...(token ? {Authorization: 'Bearer ' + token} : {}),
      ...headers,
    },
    ...(sendBody ? {body: data instanceof Uint8Array ? data : JSON.stringify(data)} : {}),
  });
}

async function signIn(base, env = secrets) {
  const res = await call(base, '/api/login', {data: {password: env.BAND_KEY}});
  assert.equal(res.status, 200);
  return (await res.json()).token;
}

test('auth fails closed, tokens are signed and rotate with the band key', async t => {
  const {base, close} = await startEnv();
  t.after(close);
  const unconfigured = await startEnv({BAND_KEY: ''});
  t.after(unconfigured.close);
  assert.equal((await call(unconfigured.base, '/api/state')).status, 503);

  assert.equal((await call(base, '/api/state')).status, 401);
  for (const password of ['', 'wrong', undefined]) {
    assert.equal((await call(base, '/api/login', {data: {password}})).status, 401);
  }
  const token = await signIn(base);
  assert.match(token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  const state = await call(base, '/api/state', {token});
  assert.equal(state.status, 200);
  assert.equal(state.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.equal((await call(base, '/api/state', {token: token + 'x'})).status, 401);
  assert.equal((await call(base, '/api/state', {token: token.slice(0, -2) + '00'})).status, 401);
  assert.equal((await call(base, '/api/logout', {token, data: {}})).status, 200);

  // Same database, different band key: existing tokens must stop working.
  const db = database();
  const a = await startEnv({DB: db});
  const oldToken = await signIn(a.base);
  await a.close();
  const b = await startEnv({DB: db, BAND_KEY: 'rotated-band-key-26'});
  t.after(b.close);
  assert.equal((await call(b.base, '/api/state', {token: oldToken})).status, 401);
  const newToken = await signIn(b.base, {BAND_KEY: 'rotated-band-key-26'});
  assert.equal((await call(b.base, '/api/state', {token: newToken})).status, 200);
});

test('CORS and origin/header guards reject foreign browser requests', async t => {
  const {base, close} = await startEnv();
  t.after(close);
  const token = await signIn(base);
  const preflight = await fetch(base + '/api/songs', {method: 'OPTIONS', headers: {Origin: ORIGIN, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type,x-app-token'}});
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /Authorization/);
  assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /X-App-Token/);

  const {generation} = await (await call(base, '/api/state', {token})).json();
  const badOrigin = await call(base, '/api/songs', {token, data: {...song(), generation}, origin: 'https://evil.example'});
  assert.equal(badOrigin.status, 403);
  const badToken = await call(base, '/api/songs', {token, data: {...song(), generation}, headers: {'X-App-Token': 'nope'}});
  assert.equal(badToken.status, 403);
  const badType = await call(base, '/api/songs', {token, data: {...song(), generation}, headers: {'Content-Type': 'text/plain'}});
  assert.equal(badType.status, 415);
  const invalidJson = await call(base, '/api/songs', {token, data: new Uint8Array([123, 34]), headers: {'Content-Type': 'application/json'}});
  assert.equal(invalidJson.status, 400);
  const publicRes = await fetch(base + '/api/public/live', {headers: {Origin: 'https://any.example'}});
  assert.equal(publicRes.status, 200);
  assert.equal(publicRes.headers.get('Access-Control-Allow-Origin'), '*');
});

test('band CRUD, Excel exports, backup and restore work over HTTP', async t => {
  const {base, close} = await startEnv();
  t.after(close);
  const token = await signIn(base);
  let state = await (await call(base, '/api/state', {token})).json();
  const generation = state.generation;

  const created = await call(base, '/api/songs', {token, data: {...song('第一首'), generation}});
  assert.equal(created.status, 200);
  const songId = (await created.json()).id;
  const show = await call(base, '/api/performances', {token, data: {...event(songId), generation}});
  assert.equal(show.status, 200);
  const showId = (await show.json()).id;
  const wish = await call(base, '/api/wishlist', {token, data: {name:'愿望', version:'原版', languages:['仅日语'], initiator:'JaL', supporters:'Saya', generation}});
  assert.equal(wish.status, 200);
  const wishId = (await wish.json()).id;

  const exported = await (await call(base, '/api/export/performances/' + showId, {token, data: {generation}})).json();
  assert.equal(exported.kind, 'performance');
  assert.equal(exported.event.items[0].note, '返场');
  const songs = await (await call(base, '/api/export/songs', {token, data: {generation, ids: [songId]}})).json();
  assert.equal(songs.songs.length, 1);

  const backupRes = await call(base, '/api/backup', {token, data: {}});
  assert.match(backupRes.headers.get('Content-Disposition'), /\.json/);
  assert.match(backupRes.headers.get('Access-Control-Expose-Headers') || '', /Content-Disposition/);
  const backup = await backupRes.json();
  assert.equal(backup.format, 'setroom-web');
  assert.equal(backup.songs.length, 1);

  // stale generation is rejected without corrupting data
  const stale = await call(base, '/api/songs/' + songId, {token, data: {...song('旧窗口'), generation: 'stale', revision: 1}});
  assert.equal(stale.status, 409);

  const restored = await call(base, '/api/restore', {token, data: backup, headers: {'X-Data-Generation': generation}});
  assert.equal(restored.status, 200);
  const previous = await call(base, '/api/backup/previous', {token, data: {}});
  assert.equal(previous.status, 200);

  state = await (await call(base, '/api/state', {token})).json();
  assert.equal(state.songs[0].name, '第一首');
  assert.equal((await call(base, '/api/songs/' + songId + '/delete', {token, data: {generation: state.generation, revision: 1}})).status, 400);
  assert.equal((await call(base, '/api/wishlist/' + wishId + '/move-to-songs', {token, data: {generation: state.generation, revision: 1}})).status, 200);
  const moved = await (await call(base, '/api/state', {token})).json();
  assert.equal(moved.songs.length, 2);
  assert.equal(moved.wishlist.length, 0);
});

test('public live endpoint returns only public performance and setlist fields and handles the /setroom prefix', async t => {
  const {base, close} = await startEnv();
  t.after(close);
  const token = await signIn(base);
  const {generation} = await (await call(base, '/api/state', {token})).json();
  const {id: songId} = await (await call(base, '/api/songs', {token, data: {...song('公开曲目'), generation}})).json();
  await call(base, '/api/performances', {token, data: {...event(songId, {name:'历史演出', status:'已完成', items:[{song_id:songId, note:'秘密备注'}]}), generation}});
  await call(base, '/api/wishlist', {token, data: {name:'秘密愿望', version:'原版', languages:['仅日语'], initiator:'JaL', supporters:'', generation}});
  await call(base, '/api/performances', {token, data: {...event(songId, {name:'取消演出', date:'2026-10-01', status:'已取消'}), generation}});
  for (const path of ['/api/public/live', '/setroom/api/public/live']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
    const data = await res.json();
    assert.equal(data.performances.length, 1);
    assert.deepEqual(data.performances[0].items, [{name:'公开曲目', version:'原版'}]);
    const text = JSON.stringify(data);
    for (const leaked of ['秘密备注', '秘密愿望', '取消演出', 'note', 'wishlist', 'revision']) assert.ok(!text.includes(leaked), leaked);
  }
  assert.equal((await fetch(base + '/api/health')).status, 200);
});

test('remember-me issues a 60-day token that slides on /api/refresh; short tokens stay short', async t => {
  const {base, close} = await startEnv();
  t.after(close);
  const decode = token => JSON.parse(Buffer.from(token.split('.')[0].replaceAll('-', '+').replaceAll('_', '/'), 'base64').toString('utf8'));
  const short = await (await call(base, '/api/login', {data: {password: secrets.BAND_KEY}})).json();
  assert.equal(short.remember, false);
  assert.equal(short.expiresIn, 12 * 3600);
  const remember = await (await call(base, '/api/login', {data: {password: secrets.BAND_KEY, remember: true}})).json();
  assert.equal(remember.remember, true);
  assert.equal(remember.expiresIn, 60 * 24 * 3600);
  const now = Math.floor(Date.now() / 1000);
  const payload = decode(remember.token);
  assert.equal(payload.remember, true);
  assert.ok(payload.expires - now > 59 * 24 * 3600 && payload.expires - now <= 60 * 24 * 3600);
  assert.equal((await call(base, '/api/state', {token: remember.token})).status, 200);

  const refreshedRes = await call(base, '/api/refresh', {token: remember.token, data: {}});
  assert.equal(refreshedRes.status, 200);
  const refreshed = await refreshedRes.json();
  assert.equal(refreshed.remember, true);
  assert.equal(refreshed.expiresIn, 60 * 24 * 3600);
  assert.notEqual(refreshed.token, remember.token);
  assert.equal((await call(base, '/api/state', {token: refreshed.token})).status, 200);

  const shortRefresh = await (await call(base, '/api/refresh', {token: short.token, data: {}})).json();
  assert.equal(shortRefresh.remember, false);
  assert.equal(shortRefresh.expiresIn, 12 * 3600);

  assert.equal((await call(base, '/api/refresh', {data: {}})).status, 401);
  assert.equal((await call(base, '/api/refresh', {token: remember.token + 'x', data: {}})).status, 401);
  assert.equal((await call(base, '/api/logout', {token: remember.token, data: {}})).status, 200);

  // rotating BAND_KEY invalidates remember tokens too
  const db = database();
  const a = await startEnv({DB: db});
  const oldRemember = await (await call(a.base, '/api/login', {data: {password: secrets.BAND_KEY, remember: true}})).json();
  await a.close();
  const b = await startEnv({DB: db, BAND_KEY: 'rotated-band-key-26'});
  t.after(b.close);
  assert.equal((await call(b.base, '/api/refresh', {token: oldRemember.token, data: {}})).status, 401);
});

test('schedule endpoints validate input, keep revisions and require auth', async t => {
  const {base, close} = await startEnv();
  t.after(close);
  const token = await signIn(base);
  const {generation} = await (await call(base, '/api/state', {token})).json();
  assert.equal((await call(base, '/api/schedule', {data: {title: '未登录', date: '2027-02-01', generation}})).status, 401);
  const created = await call(base, '/api/schedule', {token, data: {title: '周五排练', date: '2027-02-05', time: '19:30', kind: '排练', location: '排练室', note: '带新谱', generation}});
  assert.equal(created.status, 200);
  const {id} = await created.json();
  let state = await (await call(base, '/api/state', {token})).json();
  assert.equal(state.schedule.length, 1);
  assert.equal(state.schedule[0].time, '19:30');
  const bad = await call(base, '/api/schedule', {token, data: {title: 'bad', date: '2027-02-05', time: '9:5', generation}});
  assert.equal(bad.status, 400);
  const updated = await call(base, '/api/schedule/' + id, {token, data: {title: '周五排练改', date: '2027-02-06', time: '19:00', kind: '其他', location: '', note: '', generation, revision: 1}});
  assert.equal(updated.status, 200);
  const stale = await call(base, '/api/schedule/' + id, {token, data: {title: '旧窗口', date: '2027-02-06', generation, revision: 1}});
  assert.equal(stale.status, 409);
  state = await (await call(base, '/api/state', {token})).json();
  assert.equal(state.schedule[0].title, '周五排练改');
  assert.equal((await call(base, '/api/schedule/' + id + '/delete', {token, data: {generation: state.generation, revision: 2}})).status, 200);
  state = await (await call(base, '/api/state', {token})).json();
  assert.equal(state.schedule.length, 0);
});
