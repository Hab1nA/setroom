import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createServer, makeEnv} from '../server/server.mjs';
import {signFilePath, verifyFilePath} from '../server/auth.js';
import {normalizeRel, fileKind} from '../server/files.js';
import {database} from './helpers.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mP8z8BQz0AEYBxVSF+FAP5FDvcfRYWgAAAAAElFTkSuQmCC', 'base64');
const ORIGIN = 'https://endfield.localhost.cc';

async function setup(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'setroom-files-'));
  await fsp.mkdir(path.join(dir, 'LOGO', '多版式'), {recursive: true});
  await fsp.writeFile(path.join(dir, 'LOGO', '说明.txt'), 'hello setroom');
  await fsp.writeFile(path.join(dir, 'LOGO', '多版式', '图.png'), PNG);
  await fsp.writeFile(path.join(dir, 'notes.md'), '# notes');
  await fsp.writeFile(path.join(dir, '资料.docx'), 'fake docx');
  await fsp.writeFile(path.join(dir, '.hidden'), 'x');
  await fsp.writeFile(path.join(dir, '~$tmp.docx'), 'x');
  const env = makeEnv({
    BAND_KEY: 'test-band-key-26', AUTH_SECRET: 'test-private-pepper-26', ALLOWED_ORIGINS: ORIGIN,
    DB: database(), FILES_ROOT: dir, THUMB_DIR: path.join(dir, '.thumbs'),
  });
  const server = createServer(env);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(base + '/api/login', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Origin: ORIGIN, 'X-App-Token': 'setroom-web'},
    body: JSON.stringify({password: env.BAND_KEY}),
  });
  const {token} = await login.json();
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await fsp.rm(dir, {recursive: true, force: true}); });
  return {dir, base, env, token};
}

function auth(token, extra = {}) {
  return {Authorization: 'Bearer ' + token, Origin: ORIGIN, ...extra};
}

test('file path normalization and kind detection reject traversal and classify extensions', () => {
  assert.equal(normalizeRel('LOGO/多版式/图.png'), 'LOGO/多版式/图.png');
  assert.equal(normalizeRel(''), '');
  for (const bad of ['..', '../secret', 'LOGO/../../etc/passwd', 'LOGO\\..\\x', 'a//b', 'a/./b', 'a\0b']) {
    assert.throws(() => normalizeRel(bad), e => e.status === 400, bad);
  }
  assert.equal(fileKind('png'), 'image');
  assert.equal(fileKind('mp4'), 'video');
  assert.equal(fileKind('mp3'), 'audio');
  assert.equal(fileKind('pdf'), 'pdf');
  assert.equal(fileKind('md'), 'text');
  assert.equal(fileKind('psd'), 'design');
  assert.equal(fileKind('docx'), 'doc');
  assert.equal(fileKind('zip'), 'archive');
  assert.equal(fileKind('exe'), 'other');
});

test('file listing requires login, hides dotfiles, sorts folders first and signs each file', async t => {
  const {base, token} = await setup(t);
  assert.equal((await fetch(base + '/api/files')).status, 401);
  const res = await fetch(base + '/api/files', {headers: auth(token)});
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Access-Control-Expose-Headers') || '', /Content-Disposition/);
  const data = await res.json();
  assert.equal(data.path, '');
  assert.deepEqual(data.breadcrumb, [{name: '资料', path: ''}]);
  assert.deepEqual(data.entries.map(e => e.name), ['LOGO', '资料.docx', 'notes.md']);
  const dir = data.entries[0];
  assert.equal(dir.type, 'dir');
  assert.equal(dir.count, 2);
  assert.equal(dir.sig, undefined);
  const notes = data.entries.find(e => e.name === 'notes.md');
  assert.equal(notes.type, 'file');
  assert.equal(notes.kind, 'text');
  assert.equal(notes.ext, 'md');
  assert.equal(notes.size, 7);
  assert.equal(typeof notes.sig, 'string');
  assert.equal(data.entries.some(e => e.name.startsWith('.') || e.name.startsWith('~$')), false);

  const nested = await (await fetch(base + '/api/files?path=' + encodeURIComponent('LOGO'), {headers: auth(token)})).json();
  assert.equal(nested.path, 'LOGO');
  assert.deepEqual(nested.breadcrumb.map(c => c.name), ['资料', 'LOGO']);
  assert.deepEqual(nested.entries.map(e => e.name), ['多版式', '说明.txt']);
  const deep = await (await fetch(base + '/api/files?path=' + encodeURIComponent('LOGO/多版式'), {headers: auth(token)})).json();
  assert.equal(deep.entries[0].kind, 'image');
  assert.equal(deep.entries[0].name, '图.png');

  for (const bad of ['..', 'LOGO/../../x', 'LOGO/../notes.md']) {
    const r = await fetch(base + '/api/files?path=' + encodeURIComponent(bad), {headers: auth(token)});
    assert.equal(r.status, 400, bad);
  }
  assert.equal((await fetch(base + '/api/files?path=missing', {headers: auth(token)})).status, 404);
});

test('raw files require a path-bound signature and support Range, download headers and CORS', async t => {
  const {base, env, token} = await setup(t);
  const listing = await (await fetch(base + '/api/files', {headers: auth(token)})).json();
  const notes = listing.entries.find(e => e.name === 'notes.md');
  const docx = listing.entries.find(e => e.name === '资料.docx');
  const nested = await (await fetch(base + '/api/files?path=LOGO', {headers: auth(token)})).json();
  const txt = nested.entries.find(e => e.name === '说明.txt');
  assert.equal(verifyFilePath(env, notes.path, notes.sig), true);
  assert.equal(verifyFilePath(env, 'other.md', notes.sig), false);
  assert.equal(verifyFilePath(env, notes.path, signFilePath(env, notes.path, -5)), false);

  const noSig = await fetch(base + '/api/files/raw?path=' + encodeURIComponent(notes.path));
  assert.equal(noSig.status, 403);
  const wrongSig = await fetch(base + '/api/files/raw?path=' + encodeURIComponent('资料.docx') + '&sig=' + encodeURIComponent(notes.sig));
  assert.equal(wrongSig.status, 403);

  const full = await fetch(base + '/api/files/raw?path=' + encodeURIComponent(notes.path) + '&sig=' + encodeURIComponent(notes.sig), {headers: {Origin: ORIGIN}});
  assert.equal(full.status, 200);
  assert.match(full.headers.get('Content-Type'), /text\/plain/);
  assert.match(full.headers.get('Content-Disposition'), /^inline;/);
  assert.equal(full.headers.get('Accept-Ranges'), 'bytes');
  assert.equal(full.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.equal(await full.text(), '# notes');

  const part = await fetch(base + '/api/files/raw?path=' + encodeURIComponent(txt.path) + '&sig=' + encodeURIComponent(txt.sig), {headers: {Range: 'bytes=0-4'}});
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('Content-Range'), 'bytes 0-4/13');
  assert.equal(part.headers.get('Content-Length'), '5');
  assert.equal(await part.text(), 'hello');
  const suffix = await fetch(base + '/api/files/raw?path=' + encodeURIComponent(txt.path) + '&sig=' + encodeURIComponent(txt.sig), {headers: {Range: 'bytes=-3'}});
  assert.equal(suffix.status, 206);
  assert.equal(await suffix.text(), 'oom');
  const badRange = await fetch(base + '/api/files/raw?path=' + encodeURIComponent(txt.path) + '&sig=' + encodeURIComponent(txt.sig), {headers: {Range: 'bytes=999-'}});
  assert.equal(badRange.status, 416);
  assert.equal(badRange.headers.get('Content-Range'), 'bytes */13');

  const dl = await fetch(base + '/api/files/raw?path=' + encodeURIComponent(txt.path) + '&sig=' + encodeURIComponent(txt.sig) + '&dl=1');
  assert.match(dl.headers.get('Content-Disposition'), /^attachment;/);
  const binary = await fetch(base + '/api/files/raw?path=' + encodeURIComponent(docx.path) + '&sig=' + encodeURIComponent(docx.sig));
  assert.match(binary.headers.get('Content-Disposition'), /^attachment;/);
  assert.equal(binary.headers.get('Content-Type'), 'application/octet-stream');
});

test('thumbnails are generated for images only and cached under THUMB_DIR', async t => {
  const {base, dir, token} = await setup(t);
  const listing = await (await fetch(base + '/api/files?path=' + encodeURIComponent('LOGO/多版式'), {headers: auth(token)})).json();
  const image = listing.entries.find(e => e.name === '图.png');
  const thumb = await fetch(base + '/api/files/thumb?path=' + encodeURIComponent(image.path) + '&sig=' + encodeURIComponent(image.sig));
  assert.equal(thumb.status, 200);
  assert.equal(thumb.headers.get('Content-Type'), 'image/jpeg');
  const bytes = Buffer.from(await thumb.arrayBuffer());
  assert.ok(bytes.length > 20 && bytes[0] === 0xff && bytes[1] === 0xd8);
  const files = await fsp.readdir(path.join(dir, '.thumbs'));
  assert.equal(files.length, 1);
  const txtListing = await (await fetch(base + '/api/files?path=LOGO', {headers: auth(token)})).json();
  const txt = txtListing.entries.find(e => e.name === '说明.txt');
  const noThumb = await fetch(base + '/api/files/thumb?path=' + encodeURIComponent(txt.path) + '&sig=' + encodeURIComponent(txt.sig));
  assert.equal(noThumb.status, 404);
});
