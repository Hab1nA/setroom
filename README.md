# Setroom · 霓虹折叠 FoldingSpalinen 内部曲库

本仓库是 [Mashiro-Ethereal/setroom](https://github.com/Mashiro-Ethereal/setroom) 的单乐队 fork，仅供 **霓虹折叠 FoldingSpalinen** 内部使用。

- 前端（静态页）：`docs/`，通过 GitHub Pages 部署在 <https://endfield.localhost.cc/>
- 后端（API + SQLite）：`server/server.mjs`（Node 24 内置 `node:sqlite`，无第三方依赖），运行在 violet，经 Tailscale Funnel 暴露为  
  `https://violet.tail4acde8.ts.net:10000/setroom`
- 官网联动：后端公开 `GET /api/public/live`，只返回演出信息与每场歌单（曲目名称/版本），**不包含**本场备注、愿望单、曲目状态、演出经历等内部字段。官网 `genshin.localhost.cc`（仓库 `Hab1nA/folding-spalinen`）的 LIVE 区块读取该接口，并在 `assets/live-data.json` 中保留烘焙兜底数据。

相对上游的改动：

- 删除多乐队注册 / 审核 / 平台后台 / 本地 Python 版，只保留单乐队数据模型（无 `band_id` / `bands` 表）。
- 登录改为单一乐队访问 Key，签发 Bearer token（前端与 API 不同源，无法使用 `__Host` Cookie）。
- 新增公开只读接口 `/api/public/live` 与跨域白名单。
- 新增「日程」轻量日历：月视图 + 选中日详情 + 「接下来」列表；支持自定义 排练 / 演出 / 其他 日程（可选时间、地点、备注），并自动显示「未来演出」中的计划中/已完成演出（可点击跳转演出详情）。日程仅内部可见，不进入公开接口；JSON 备份新增可选 `schedule` 字段（旧备份恢复时保留现有日程）。
- 新增「资料」只读文件库：浏览 violet HDD 上的 `00数据备份/霓虹折叠 Backup`（`FILES_ROOT` 可覆盖），支持文件夹层级、当前目录搜索、图片缩略图（violet 本机 Pillow 生成并缓存到 `data/thumbs/`）、图片/视频/音频/PDF/文本在线预览与下载（支持 Range）。列表接口需乐队 Bearer 登录；`/api/files/raw` 与 `/api/files/thumb` 使用路径绑定的短时 HMAC 签名 URL（不把 session token 放进 URL），路径解析禁止 `..` 与符号链接逃逸。
- 前端视觉系统改为与官网一致的纸色 / 墨色 / 霓虹青品红配色，复用官网字体子集与官方 LOGO。
- 新增 `server/import-backup.mjs` 导入上游网页版 v4 JSON 备份。

## 本地运行

需要 Node.js 22.5+（本机/服务器使用 24）。

```sh
# 导入真实曲库备份（数据库文件在 data/，已 gitignore，不会进仓库）
DB_PATH=./data/setroom.sqlite BAND_KEY=你的Key AUTH_SECRET=至少12位随机串 node server/import-backup.mjs 备份.json --replace

# 启动 API（127.0.0.1:8790）
DB_PATH=./data/setroom.sqlite BAND_KEY=你的Key AUTH_SECRET=... npm start

# 预览前端：本地任意静态服务器打开 docs/（config.js 会把 localhost 指向 127.0.0.1:8790）
python -m http.server 8080 --directory docs
```

测试：`npm test`；语法检查：`npm run check`。

## 部署（violet）

```sh
# 服务器目录：~/setroom/{server/,migrations/,setroom.env,data/}
# setroom.env: PORT=8790 BAND_KEY=... AUTH_SECRET=... ALLOWED_ORIGINS=https://endfield.localhost.cc,https://genshin.localhost.cc
# cron（supercronic，每分钟保活）：
* * * * * /home/xkz/setroom/server/keepalive.sh >/dev/null 2>&1
```

Tailscale Funnel 追加路径（端口 10000 已用于 hab1na-status，新增 `/setroom` 前缀路由）：

```sh
tailscale funnel --bg --https=10000 --set-path=/setroom http://127.0.0.1:8790
```

后端同时兼容带/不带 `/setroom` 前缀的请求路径。

## 官网同步

```sh
# 在 folding-spalinen 仓库中：从 setroom API 重烘焙官网 LIVE 区块和兜底 JSON
node scripts/build-live.mjs --api https://violet.tail4acde8.ts.net:10000/setroom/api/public/live --write
```

官网运行时还会在加载 / 回到页面 / 每 60 秒读取公开接口；接口不可达时保留烘焙快照。
`assets/live-meta.json` 按日期保存官网的展示标题、副标题与相关链接（公开信息），不属于 setroom 数据。

## 自动登录

登录页勾选「记住此设备」后，服务端签发 60 天有效期的 HMAC 签名凭证（`remember` token，存于浏览器 localStorage）；每次打开页面或超过 1 小时回到页面时调用 `POST /api/refresh` 换成新的同类型凭证（滑动续期），只要 60 天内打开过就不需要重新输入访问 Key。取消勾选时凭证有效期仍为 12 小时（活跃使用也会自动续期）。浏览器不保存访问 Key 本身；退出登录只清除当前浏览器中的凭证（服务端为无状态签名凭证，不会吊销其他设备上的凭证）；更换 `BAND_KEY` 会让所有旧凭证（含 remember）立即失效。
