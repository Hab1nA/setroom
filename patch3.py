NL = chr(10)
p = 'server/files.js'
s = open(p, encoding='utf-8').read()
old = "export async function sendThumbFile(env, req, res, rel, cors) {"
new = "export async function sendThumbFile(env, req, res, rel, cors, size = THUMB_SIZE) {\n  const width = Math.max(240, Math.min(1600, Number(size) || THUMB_SIZE));"
assert old in s; s = s.replace(old, new, 1)
old = "if (!stat.isFile() || stat.size === 0 || stat.size > 60 * 1024 * 1024) throw new AppError('无法生成缩略图', 404);"
new = "if (!stat.isFile() || stat.size === 0 || stat.size > 80 * 1024 * 1024) throw new AppError('无法生成缩略图', 404);"
assert old in s; s = s.replace(old, new, 1)
old = "${Math.round(stat.mtimeMs)}" + NL + "${THUMB_SIZE}`"
new = "${Math.round(stat.mtimeMs)}" + NL + "${width}`"
assert old in s, 'key anchor'; s = s.replace(old, new, 1)
old = "[THUMB_SCRIPT, target, tmp, String(THUMB_SIZE)]"
new = "[THUMB_SCRIPT, target, tmp, String(width)]"
assert old in s; s = s.replace(old, new, 1)
open(p, 'w', encoding='utf-8').write(s)

p = 'server/server.mjs'
s = open(p, encoding='utf-8').read()
old = "if (pathname === '/api/files/thumb') { await sendThumbFile(env, req, res, rel, cors); return; }"
new = "if (pathname === '/api/files/thumb') { await sendThumbFile(env, req, res, rel, cors, Number(params.get('w')) || 480); return; }"
assert old in s; s = s.replace(old, new, 1)
open(p, 'w', encoding='utf-8').write(s)

p = 'docs/app.js'
s = open(p, encoding='utf-8').read()
old = """async function loadFiles(path) {
  filesState.loading = true; filesState.error = '';
  filesState.path = path || ''; filesState.query = '';
  render();"""
new = """async function loadFiles(path) {
  const target = path || '';
  if (target !== filesState.path) filesState.loaded = false;
  filesState.loading = true; filesState.error = '';
  filesState.path = target; filesState.query = '';
  render();"""
assert old in s; s = s.replace(old, new, 1)
old = "  if (entry.kind === 'image') body = `<div class=\"file-preview-media\"><img src=\"${E(rawUrl)}\" alt=\"${E(entry.name)}\"></div>`;"
new = "  if (entry.kind === 'image') {\n    const previewUrl = ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif'].includes(entry.ext) ? fileUrl('/api/files/thumb', entry, 'w=1600') : rawUrl;\n    body = `<div class=\"file-preview-media\"><img src=\"${E(previewUrl)}\" alt=\"${E(entry.name)}\"></div>`;\n  }"
assert old in s; s = s.replace(old, new, 1)
open(p, 'w', encoding='utf-8').write(s)

p = 'docs/style.css'
s = open(p, encoding='utf-8').read()
s = s.replace(".file-crumbs{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:13px;min-width:0;}", ".file-crumbs{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:13px;min-width:0;flex:1 1 280px;}")
s = s.replace(".files-tools{display:flex;align-items:center;gap:12px;flex-wrap:wrap;flex:1;justify-content:flex-end;min-width:220px;}", ".files-tools{display:flex;align-items:center;gap:12px;flex-wrap:wrap;flex:0 1 auto;justify-content:flex-end;min-width:0;}")
s = s.replace(".files-tools .search{min-width:200px;max-width:320px;flex:1;}", ".files-tools .search{min-width:200px;max-width:320px;flex:0 1 260px;}")
open(p, 'w', encoding='utf-8').write(s)
print('patch3 done')
