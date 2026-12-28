# Zorr Hub

统一的 Zorr 工具站：重组机配方实时显示 + Discord 生物刷新/击杀/服务器重启完整追踪。

本项目将 `zorr-assembler` 与 `zorr-mob-notifier` 两个 MIT 项目重构为单一仓库，提供：

- **首页 `/`**：当前重组配方（倒计时自动切换、花瓣图标、收藏标记、快照/实时徽章）与生物刷新概览。
- **重组配方 `/assembler/`**：55 条配方、104 个花瓣图标；搜索、全部/仅当前/即将/收藏筛选、材料反查、收藏与浏览器通知、合成次数倍率、本地/UTC 时区切换、中英文界面、快照数据警告。
- **生物刷新 `/spawn/`**：SSE 实时流 + 轮询兜底；通知规则编辑器（花瓣/生物/变体，多选、按住多选、范围选择）；快捷筛选；服务器历史搜索与分页；收藏生物；统计（24h/7d/全部）；CSV/JSON 导出；运维面板（状态、频道回溯进度、未解析死信、本地管理操作）；服务器重启弹窗；掉落概率弹窗；中英文界面；桌面通知。
- **后端 `bot/`**：基于 Discord 用户 token（`discord.py-self`）实时抓取公告频道，解析刷新、击杀（消息编辑）、服务器重启；SQLite schema v2；多频道与可恢复回溯检查点；容忍未知生物/变体/稀有度；默认无限保留历史；死信记录；历史/搜索/统计/导出/SSE/管理接口；本地一体化模式直接托管 `dist/`。

## 目录结构

```
apps/
  assembler/   重组配方前端与提取/快照脚本，data/snapshot/ 为内置快照
  spawn/       生物刷新前端、目录与图集资源、构建脚本
  hub/         统一首页
bot/
  main.py      Discord 客户端、多频道回溯、--local/--serve/--demo 入口
  notifier/    parser.py / store.py / api.py
shared/        共享 i18n、时间数字格式化、主题 CSS
worker/        Cloudflare Worker 代理（仅代理公开只读接口）
scripts/       build-all.mjs、serve.mjs、test-python.mjs
tests/         Worker 代理测试
deploy/        VPS 安装脚本、systemd 与 nginx 模板
dist/          构建产物（不提交）
var/           运行时 SQLite 数据库（不提交）
```

## 架构

```
Discord 公告频道（多频道）
        │  discord.py-self（用户 token）
        ▼
bot/main.py  ChannelReader ── 解析/回溯/检查点 ──► notifier/parser.py
        │                                               │
        │                                               ▼
        │                                     notifier/store.py（SQLite v2）
        │                                               │
        └──────────── notifier/api.py（SSE/历史/统计/导出/死信/管理）◄──┐
                            │                                          │
              本地 --local │ 独立 --serve（Bearer API_TOKEN）          │
                            ▼                                          │
          dist/（Hub + Assembler + Spawn 静态站）          Cloudflare Worker（只读代理）
                            ▲
                            │
       apps/assembler ── 实时提取 / 快照（data/snapshot）
       apps/spawn     ── 目录/图集/筛选/规则/通知/导出
       apps/hub       ── 当前配方与刷新概览
```

## 环境要求

- Node.js >= 24。**实时提取重组配方**依赖 `isolated-vm` 原生模块，当前仅对 Node 24（abi 137）等版本有预编译包；Node 26 下构建会自动回退到快照模式。已使用 Node 24 实际验证实时提取成功（55 条配方、104 个图标、mode=live）。
- Python 3.11+。
- 实时提取配方时需要本机 Chrome 或 Edge（脚本会自动探测，可用 `CHROME_PATH` 指定）。
- Windows / Linux 均可运行；本地演示与测试不依赖网络或 Discord token。

## 安装

```bash
npm install
python -m venv .venv
# Windows:
.venv\Scripts\pip install -r bot/requirements.lock
# Linux/macOS:
.venv/bin/pip install -r bot/requirements.lock
```

若在 Node 26 上 `npm install` 因 `isolated-vm` 原生编译失败，可使用：

```bash
npm install --ignore-scripts --no-audit --no-fund
```

此时仍可执行全部构建（配方使用内置快照），但实时提取需切换到 Node 24。

## 配置

复制 `.env.example` 为项目根目录 `.env`（程序只读取项目根目录的 `.env`）：

| 变量 | 说明 |
| --- | --- |
| `DISCORD_TOKEN` | Discord **用户** token（非 Bot token），切勿提交或分享 |
| `GUILD_ID` | 目标服务器 ID，默认 `1331301490538840144`；留空则只按频道过滤 |
| `CHANNEL_IDS` | 公告频道 ID 列表，逗号分隔，默认 `1541811459913416764`；兼容旧 `CHANNEL_ID` |
| `API_TOKEN` | `--serve` 必填；`--local` 可选。用 `python -c "import secrets; print(secrets.token_urlsafe(48))"` 生成 |
| `BOT_HOST` / `BOT_PORT` | HTTP 监听地址与端口，默认 `127.0.0.1:8090`；`--local` 仅允许回环地址 |
| `DATABASE_PATH` | 正式数据库路径，默认 `var/spawns.sqlite3`；演示模式固定 `var/demo.sqlite3` |
| `STATIC_DIR` | `--local` 托管的静态目录，默认 `dist` |
| `SPAWN_RETENTION` | 刷新记录保留条数，`0` 表示不裁剪（默认） |
| `CHANGE_RETENTION` | 变更游标日志保留条数，`0` 表示不裁剪（默认） |
| `RESTART_RETENTION` | 重启公告保留条数，默认 `500` |
| `BACKFILL_LIMIT` | 每次回溯每频道最多扫描条数，`0` 表示全量 |
| `RECONCILE_LIMIT` | 启动时重读最近消息数以补抓离线击杀，默认 `200` |

## 构建

```bash
npm run build
```

依次构建 `dist/assembler/`、`dist/spawn/`、`dist/hub/` 与首页 `dist/index.html`。配方构建会先尝试实时提取，失败时回退到 `apps/assembler/data/snapshot/` 并在页面显示“快照数据”警告。

单独命令：

```bash
npm run build:assembler          # 尝试实时提取，失败时回退快照
node apps/assembler/scripts/build.mjs --snapshot   # 强制使用内置快照
npm run snapshot:assembler       # 从刚构建的实时 dist 重新生成快照
npm run snapshot:assembler:live  # 从 https://zorr.imouto.life/assembler/ 抓取快照
npm run build:spawn
npm run build:hub
```

## 运行

### 本地一体化 + 演示数据（无需 Discord）

```bash
# Windows
.venv\Scripts\python.exe bot/main.py --local --demo
# Linux/macOS
.venv/bin/python bot/main.py --local --demo
```

打开 `http://127.0.0.1:8090/`。演示模式写入独立 `var/demo.sqlite3`，每 12 秒生成一次刷新/击杀事件（每 4 轮附带一次服务器重启），包含未知生物样例，适合验证前端、SSE、统计、导出与运维面板。

### 本地一体化 + 真实 Discord

```bash
.venv\Scripts\python.exe bot/main.py --local
```

在 `.env` 填写 `DISCORD_TOKEN`、`CHANNEL_IDS` 等。`--local` 仅绑定回环地址，同源浏览器无需 token；启动后自动解析频道、执行可恢复历史回溯并重读最近消息补抓离线击杀。

常用参数：

- `--no-backfill`：跳过启动时的历史回溯。
- `--rescan`：忽略并清除 `backfill:{channel}:*` 检查点，重新全量扫描历史。
- `--backfill-limit N` / `--reconcile-limit N`：限制单次回溯/启动重读条数。
- `--limit N`：等价的历史回溯条数上限（默认 `0` 全量）。

### 独立 API 服务（供 Cloudflare Worker 反向代理）

```bash
.venv\Scripts\python.exe bot/main.py --serve
```

需要 `.env` 中 `API_TOKEN`。所有 `/api/*` 与 `/spawn/api/*` 请求须携带 `Authorization: Bearer <API_TOKEN>`（`/healthz` 除外）。`GET /api/stream` 额外接受 `?token=<API_TOKEN>`，供浏览器 `EventSource` 使用。跨域访问由 `.env` 的 `CORS_ORIGINS` 控制（逗号分隔；未设置时 `--serve` 默认 `*`）。

### 在线站点连接本地机器人（cloudflared 隧道）

在线站点 `https://zorr-hub.traesite.cn` 是纯静态前端，实时数据由本机机器人经 HTTPS 隧道提供：

1. 确认 `.env` 已填写 `API_TOKEN`（已预生成）和 `DISCORD_TOKEN`（Discord 用户 token）；`CORS_ORIGINS` 包含 `https://zorr-hub.traesite.cn`（本地直连同源访问无需 CORS）。
2. 运行一键脚本（自动下载/启动 cloudflared 和 `bot/main.py --serve`）：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start-online.ps1
# 先验证隧道与前端：加 -Demo 使用演示数据
powershell -ExecutionPolicy Bypass -File scripts\start-online.ps1 -Demo
```

3. 脚本会打印本次随机隧道地址 `https://xxxx.trycloudflare.com`。打开在线站点 `/spawn/#api-config`（或首页“配置 API”），填入该地址与 `.env` 中的 `API_TOKEN`，保存并重连即可。配置保存在当前浏览器 `localStorage`（`zorr.apiBase` / `zorr.apiToken`），首页与 `/spawn/` 共用；也可通过 `?api=<地址>&token=<token>` 一次性写入后自动清理地址栏。

注意：隧道地址每次重启都会变化，需要重新复制；浏览器必须保持能访问该地址；`--serve` 管理写接口默认关闭，运维面板中的管理按钮仅在本地 `--local` 模式可用。

### 公开 API

| 路径（`/spawn` 前缀可互换） | 说明 |
| --- | --- |
| `GET /healthz` | 健康检查 |
| `GET /api/status` | 连接状态、计数、回溯进度、未知生物、死信数、保留策略等 |
| `GET /api/events?after=<cursor>` | 快照/增量轮询 |
| `GET /api/stream` | SSE（`snapshot` / `spawn` / `death` / `restart` / `status`，支持 `Last-Event-ID`） |
| `GET /api/history?q=&mob=&rarity=&variant=&type=&alive=&killer=&channel=&from=&to=&known=&before=&limit=` | 历史搜索与分页（新→旧） |
| `GET /api/stats?window=24h|7d|all&channel=` | 聚合统计 |
| `GET /api/export?format=csv|json&<筛选>` | 导出（CSV 带 UTF-8 BOM） |
| `GET /api/dead-letters?limit=` | 未解析公告死信 |
| `POST /api/admin/reconcile` | 本地/直连管理：重读最近消息（demo 或未注册回调返回 409） |
| `POST /api/admin/backfill` | 本地/直连管理：清空检查点并重新回溯 |

## 部署

### Cloudflare Worker + Pages/Assets

1. `npm run build` 生成 `dist/`。
2. 配置 `.dev.vars`（本地）或 Wrangler secrets（线上）：
   - `BOT_API_URL`：后端 HTTPS 地址（本地开发可用 `http://127.0.0.1:8090`）。
   - `BOT_API_TOKEN`：与 `.env` 中 `API_TOKEN` 相同。
3. 本地联调：`npx wrangler dev`；部署：`npx wrangler deploy`。

Worker 仅代理 `/spawn/api/{events,status,stream,history,stats,export,dead-letters}` 的 GET 请求并转发查询参数；管理写接口不会暴露到 Worker。

### VPS（Debian/Ubuntu）

```bash
bash deploy/install-vps.sh
```

脚本同步代码到 `/opt/zorr-hub`、创建 `zorr` 系统用户、安装依赖、执行快照构建、创建 `.venv`，首次运行会提示编辑 `/opt/zorr-hub/.env` 后重新执行以安装并校验 `zorr-hub.service`。Nginx 反向代理模板见 `deploy/nginx.conf.template`（同时代理静态站点与 `/spawn/api/*`、显式封禁 `/spawn/api/admin/*`、开启 gzip 与安全响应头）。`--serve` 模式默认不注册管理写接口；建议使用 Node 24 LTS 以获得实时配方提取能力。

## 测试

```bash
npm test             # Node：组装器构建/配方/渲染/调度，Spawn 匹配/存储/概率/重启/代理，统一 Worker
npm run test:python  # Python：配置、解析器、存储迁移与查询、API、本地静态托管、多频道回溯
npm run lint         # JS 语法与 i18n 键唯一性检查
npm run build:static # 跳过实时提取，使用快照构建全部站点（适合 CI / 离线）
npm run dev          # 同时启动 --local --demo 后端与带 API 代理的静态预览
```

`test:python` 会自动优先使用项目 `.venv` 中的 Python。`bot/requirements.lock` 锁定完整 Python 依赖；`git` 仓库自带的 Node 24 版本由 `.nvmrc` 声明。静态资源通过构建期压缩（Assembler 花瓣降采样至 256px、JS 压缩；Spawn 图集转 WebP 并预加载）。

## 数据来源与说明

- 重组配方与花瓣图标来自 `https://zorr.pages.dev/` 客户端脚本（上游提取逻辑参考 MIT 许可的 `zorr-assembler`）。已用 Node 24 + 本机 Chromium 完成实时提取验证（脚本 `https://zorr.pages.dev/1KAMP6GFL.js`，sha256 `6437dff4d72a...`，55 条配方、104 个花瓣、轮换间隔 3600000ms、schemaVersion 3）。`apps/assembler/data/snapshot/` 也已由该次实时提取刷新，供 Node 26 或离线构建回退；另可用 `npm run snapshot:assembler:live` 从 `https://zorr.imouto.life/assembler/` 抓取快照。
- 生物目录与图集（179 生物 / 575 花瓣）来自 MIT 许可的 `zorr-mob-notifier`。
- 刷新/击杀/重启公告来自 Discord 公告频道。解析器对未知生物名、未知变体、未知稀有度采取容忍策略并标记 `known=false`，同时在运维面板统计未知生物与未解析死信；击杀支持 `damagePct` 与后到击杀者/伤害修正。
- 默认不裁剪历史数据（`SPAWN_RETENTION=0`、`CHANGE_RETENTION=0`），可通过 `.env` 改为有界保留。
- 历史回溯按频道保存 `backfill:{channel}:oldest_id/newest_id/complete` 检查点，中断后可继续；`--rescan` 可强制重扫。
- `调研附件/` 与 `zorr-pro-*.md` 为既有调研资料，保留在仓库中但不参与构建，也不会发布到 `dist/`。
- 许可与第三方声明见 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`。

## 故障排查

- **配方提取失败 / 构建回退快照**：确认 Node 版本为 24（`isolated-vm` 预编译）且能访问 `zorr.pages.dev`，并安装本机 Chrome/Edge 或设置 `CHROME_PATH`。可先执行 `npm run build:assembler` 查看详细日志；离线或调试前端时使用 `node apps/assembler/scripts/build.mjs --snapshot` 或 `npm run snapshot:assembler:live`。页面出现“快照数据”徽章即表示当前使用快照。
- **Discord 登录失败**：确认 `.env` 使用**用户 token**（非 Bot token）、未过期且未被 Discord 风控；检查 `GUILD_ID` 与 `CHANNEL_IDS` 是否为该账号可读频道。日志会区分配置缺失、登录异常与消息解析死信；未解析公告可在页面运维面板或 `/api/dead-letters` 查看。
- **管理按钮不可用**：管理操作仅在 `--local` 且非 `--demo` 的本机回环地址启用（本地管理 POST 还需带 `X-Zorr-Admin: 1`，页面会自动附带）；`--serve` 默认不注册管理写接口，Cloudflare Worker 与 Nginx 模板也不会代理 `/spawn/api/admin/*`。
- **`--serve` 返回 401**：请求需携带 `Authorization: Bearer <API_TOKEN>`，并确认 `.env` 中 `API_TOKEN` 与 Worker 的 `BOT_API_TOKEN` 一致。
- **端口占用 / 无法绑定**：修改 `.env` 中 `BOT_HOST`、`BOT_PORT`；`--local` 只允许 `127.0.0.1`、`localhost`、`::1`。
- **Python 依赖安装失败**：确认使用 Python 3.11+ 与项目 `.venv`；`npm run test:python` 会自动选用 `.venv` 解释器。

## 已知限制

- 实时提取依赖 Node 24 可用的 `isolated-vm` 预编译包与本机 Chrome/Edge。本次已用 Node 24 成功执行实时提取并生成 `dist/assembler`（live 模式）；若在默认 Node 26 下重新运行 `npm run build`，会自动回退到已刷新的快照并在页面显示“快照数据”徽章。需要实时提取时请切换到 Node 24 后运行 `npm run build:assembler`。
- 真实 Discord 抓取需要用户自行配置有效的 Discord 用户 token；本仓库验证使用单元测试与 `--demo` 演示模式。使用用户 token 可能违反 Discord 服务条款，请自行评估风险。
- Cloudflare Worker 不代理管理写接口；`--local` 模式的管理按钮仅在非 demo 的本机回环地址启用。

## English Quick Start

```bash
npm install
python -m venv .venv && .venv/bin/pip install -r bot/requirements.lock
npm run build
.venv/bin/python bot/main.py --local --demo   # http://127.0.0.1:8090/
```

- Copy `.env.example` to `.env` for live Discord (`DISCORD_TOKEN`, `GUILD_ID`, comma-separated `CHANNEL_IDS`, `API_TOKEN` for `--serve`).
- `bot/main.py --serve` exposes the authenticated API; `worker/` proxies only public read routes for Cloudflare deployment (`wrangler.toml`, `.dev.vars`).
- `npm test` and `npm run test:python` run the Node and Python suites.
- Live extraction was verified with Node 24 against `https://zorr.pages.dev/` (55 recipes / 104 icons, mode=live); the current `dist/assembler` is a live build and the checked-in snapshot was refreshed from the same extraction. On Node 26 the build falls back to the snapshot and labels it explicitly.
