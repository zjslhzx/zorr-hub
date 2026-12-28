# Zorr Hub 重构实施计划（Assembler + Spawn + Discord 完整抓取）

## 1. Summary

在当前目录从零搭建统一项目 **Zorr Hub**，以 MIT 许可的两个参考仓库为基线合并其架构与资源，并补齐“完整捕捉 Discord 刷新/击杀信息”和人性化功能：

- `https://github.com/suicanifuramu/zorr-assembler` → `apps/assembler/`：构建时从游戏客户端提取配方、渲染花瓣图标，前端按小时实时显示当前/后续配方。
- `https://github.com/suicanifuramu/zorr-mob-notifier` → `apps/spawn/` + `bot/` + `worker/`：Discord 用户 token 读取公告频道，SQLite 存储，SSE/JSON API，前端实时显示刷新/击杀/重启。
- 新增 `apps/hub/` 统一首页与状态总览；`shared/` 提供中英双语、主题、时间格式化。
- 默认 **中文**，支持中英切换；生物/花瓣/稀有度/变体等游戏专有名词保留英文原名。
- 两种运行方式都保留：
  1. **本地一体化**（默认）：`python bot/main.py --local` 同时运行 Discord 读取器、API、静态站点托管，Windows 可直接使用。
  2. **参考部署架构**：`dist/` 静态资源 + 独立 `bot --serve` + Cloudflare Worker 代理（保留 `wrangler.toml`、`worker/`、`deploy/`）。

“完整捕捉”的核心改动（相对参考仓库的缺口）：

| 参考仓库缺口 | 新实现 |
|---|---|
| 只读单个频道 | `CHANNEL_IDS` 可配置多频道，默认含参考公告频道 `1541811459913416764` |
| 快照/界面只返回最近 100 条，SQLite 仅保留 2000 条 | 默认全量保留（可配置上限）；新增分页历史、服务端搜索、统计、导出 API；界面“加载更早” |
| 解析器只认识 catalog 中 179 个生物，未知生物被丢弃 | 容错解析未知生物/稀有度/变体，仍入库并显示“未知生物”；无法解析的公告进入死信表并在运维面板告警 |
| 默认只回溯 20/500 条消息，且不核对旧消息的死亡编辑 | 默认完整回溯并断点续扫；启动时核对最近消息的编辑/死亡；支持手动重扫 |
| 击杀只记录 `killedBy`，丢弃伤害百分比 | 增加 `damagePct` 解析与展示 |
| 仅英文 | 中英双语界面与通知文案 |
| 无运维界面 | 状态栏 + 运维面板（频道、回溯进度、解析计数、死信样本、重扫按钮） |

保留当前目录已有调研文档与截图，不删除、不移动；新代码与其并存，README 说明二者关系。

---

## 2. Current State Analysis

### 2.1 当前工作区

- 只有调研资料：`zorr-pro-Assemble配方与版本演变.md`、`zorr-pro-重组配方规律.md`、`调研附件/`、`.probe/`，**没有旧项目代码**。
- 调研文档记录的是旧版 48 条/已核实 36 条配方；实测线上 `https://zorr.imouto.life/assembler/` 已更新为 **55 条配方、104 个花瓣图标、周期 1 小时**，因此新项目必须走“实时提取 + 可刷新”，不能硬编码调研数据。

### 2.2 参考仓库 1：zorr-assembler

- 纯静态站点 + 构建期数据管线（Node ESM）：
  - `scripts/build.mjs`：抓取 `https://zorr.pages.dev/` → 定位唯一游戏 JS → `webcrack` + `zorr-deobfuscator` 反混淆 → `extract()` → Chromium 渲染花瓣瓦片 → 生成带内容哈希的 `dist/`。
  - `scripts/lib/extract.mjs`：按 AST 结构定位配方文本、稀有度表、渲染函数、数量标签绘制代码、轮换周期 `intervalMs`（当前 3600000）；找不到唯一锚点直接构建失败。
  - `scripts/lib/browser.mjs`：用 `@sparticuz/chromium` + `playwright-core` 在真实 Chromium 中运行游戏原始 Canvas 函数；`paint.mjs` 适配单槽位渲染。
  - `src/schedule.mjs`：`slotAt` / `recipeAtSlot` 按设备时钟与周期计算当前槽位。
  - `src/app.js`：显示当前 + 一整轮配方、倒计时、合成次数倍率（localStorage）、图标 + 数量标签叠加。
- 线上数据结构（已抓取验证）：`schemaVersion: 3`，字段 `source / intervalMs / slot / rendering / rarity / recipes / petals`；`slot` 字段名随混淆变化（当前 `petal:"qc", rarity:"fc", count:"qh"`），必须保持动态读取。
- 限制：`browser.mjs` 依赖 Linux 版 `@sparticuz/chromium`，Windows 上需改为优先使用本机 Chrome/Edge。

### 2.3 参考仓库 2：zorr-mob-notifier

- 后端（Python 3.11+，aiohttp + discord.py-self）：
  - `main.py`：读取 `.env`，`ChannelReader` 读取单频道历史后监听 `on_message` / `on_message_edit` / `on_raw_message_edit`；`--serve` 启动 API；`--demo` 合成演示数据。
  - `notifier/parser.py`：解析 `<Variant> <Rarity> <Mob> has spawned!`、`... was defeated by @killer with X% damage!`、`Server Restarted!`；只接受 catalog 内生物；死亡是原消息原地编辑，用编辑时间作死亡时间。
  - `notifier/store.py`：SQLite 表 `spawns / changes / restarts / meta`；死亡原地更新投影并追加变更游标；保留 2000 条 spawn、4000 条 changes、100 条 restart。
  - `notifier/api.py`：`/api/status`、`/api/events?after=`、`/api/stream`（SSE，`Last-Event-ID`/`after`，快照/增量/心跳）；Bearer token 鉴权。
- 前端（esbuild 打包）：
  - `src/app.js` 等：catalog 索引、规则过滤（花瓣/生物/变体）、掉落概率、桌面通知、去重、重启弹窗、掉落详情；`data/catalog.json`（179 生物、575 花瓣、18 变体）+ 图集 PNG + Fredoka One 字体。
  - 快照只保留最近 100 条；`validEvent` 会丢弃 catalog 外生物。
- 部署：Cloudflare Worker 静态资源 + `/spawn/api/*` 代理，`BOT_API_TOKEN` 只在服务端注入；`deploy/` 提供 VPS systemd/nginx 模板。

### 2.4 环境约束

- 本机：Node `v26.13.0`（参考 `engines` 写 `<25`，需放宽并验证）、npm `11.20.0`、Python `3.11.7`、git `2.52.0`；**无 `uv`**，改用 `python -m venv` + `pip`。
- 本机有 Chrome 与 Edge，可用于 Assembler 构建期渲染。
- 线上 `https://zorr.imouto.life/spawn/api/events` 实测返回 `snapshot + 100 events + status + restarts`，`sourceUrl` 中公告频道为 `1541811459913416764`、Guild 为 `1331301490538840144`。
- 真实 Discord 抓取需用户在 `.env` 填入 `DISCORD_TOKEN`（用户 token）；未提供时用 `--demo` 与测试夹具验证，不阻塞开发。

---

## 3. Proposed Changes

### 3.1 目标目录结构

```text
d:\TRAE\zorr重构配方\
├─ package.json                     # 根脚本：build / build:assembler / build:spawn / build:hub / test
├─ package-lock.json
├─ .gitignore                       # dist/、node_modules/、.venv/、var/、.cache/、.env、.dev.vars
├─ .env.example                     # 预填参考频道/Guild，留空 DISCORD_TOKEN
├─ README.md                        # 中英说明：架构、安装、本地/部署、数据来源、限制
├─ LICENSE / THIRD_PARTY_NOTICES.md # 保留参考仓库 MIT 与第三方声明
├─ shared/
│  ├─ i18n.mjs                      # 中英词典、t()、语言持久化、静态 data-i18n 应用
│  ├─ format.mjs                    # 相对时间、倒计时、时区、数字格式化
│  └─ theme.css                     # 共享设计 token、顶栏/导航/语言切换/响应式
├─ apps/
│  ├─ assembler/
│  │  ├─ src/{index.html,app.js,schedule.mjs,style.css}
│  │  ├─ scripts/{build.mjs,capture-snapshot.mjs,fetch-live-snapshot.mjs}
│  │  ├─ scripts/lib/{extract.mjs,browser.mjs,paint.mjs}
│  │  ├─ data/snapshot/             # 快照兜底：recipes.json、quantity.js、font.ttf、petals/*.png、manifest.json
│  │  └─ tests/                     # 移植 + 新增单测
│  ├─ spawn/
│  │  ├─ src/{index.html,app.js,style.css,lifecycle.js,matching.js,probability.js,restarts.js,selection.js,storage.js,feed.js}
│  │  ├─ scripts/build.mjs
│  │  ├─ data/catalog.json
│  │  ├─ public/{sw.js,_headers,assets/{fredoka-one.ttf,mob-atlas.png,petal-atlas.png},licenses/*}
│  │  └─ tests/
│  └─ hub/
│     ├─ src/{index.html,app.js,style.css}
│     └─ scripts/build.mjs
├─ bot/
│  ├─ main.py
│  ├─ notifier/{__init__.py,parser.py,store.py,api.py}
│  ├─ requirements.txt              # discord.py-self>=2.0.0, python-dotenv>=1.2.4, aiohttp>=3.14.5
│  ├─ pyproject.toml                # 保留元数据，便于未来 uv
│  └─ tests/{test_spawns.py,test_config.py,fixtures/*.json}
├─ worker/{index.js,proxy.js}
├─ scripts/{build-all.mjs,build-hub.mjs,serve.mjs}
├─ deploy/{nginx.conf.template,zorr-hub.service.template,install-vps.sh}
├─ wrangler.toml                    # 统一 Worker + 静态资源
├─ dist/                            # 构建产物：index.html、assembler/、spawn/（gitignore）
└─ var/                             # 运行时 SQLite（gitignore）
```

保留原调研文件 `zorr-pro-*.md`、`调研附件/`、`.probe/` 原位置不动。

### 3.2 共享层 `shared/`

1. `shared/i18n.mjs`
   - 导出 `LANGS = ['zh','en']`、`DEFAULT_LANG = 'zh'`、`getLang()`、`setLang(lang)`、`t(key, vars)`、`applyI18n(root=document)`、`onLangChange(fn)`。
   - 语言存 `localStorage['zorr.lang']`，切换时更新 `<html lang>`、所有 `[data-i18n]` / `[data-i18n-placeholder]` / `[data-i18n-title]` / `[data-i18n-aria]`，并派发 `zorr:langchange`。
   - 词典按模块分命名空间：`common.*`、`hub.*`、`assembler.*`、`spawn.*`、`ops.*`。
   - 游戏专有名词（生物/花瓣/变体/稀有度名）不翻译，只翻译 UI 文案、提示、状态、相对时间、通知标题模板。
2. `shared/format.mjs`
   - `formatRemaining(ms, lang)`、`formatUntil(ms, lang)`、`formatRelative(iso, lang, now)`、`formatClock(date, lang, {timeZone})`、`timeZoneLabel()`。
3. `shared/theme.css`
   - 复用参考站点色板（背景 `#121916`、文字 `#edf3ef`、次要 `#9db3a5`、Super `#2BFFA3`），定义统一顶栏 `.zh-topbar`、导航链接、语言切换按钮 `.lang-switch`、卡片、响应式断点。

### 3.3 Assembler 模块 `apps/assembler/`

**移植与改造**

- 从参考仓库复制 MIT 代码到 `apps/assembler/`：`scripts/build.mjs`、`scripts/lib/{extract,browser,paint}.mjs`、`src/{app.js,schedule.mjs,index.html,style.css}`、`tests/*`。
- `scripts/build.mjs`：
  - 路径改为模块根 `apps/assembler/`，输出目录改为根 `dist/assembler/`（支持 `--out` 覆盖）。
  - 保留全部安全校验与“提取不唯一即失败”策略；保留 `schemaVersion: 3` 数据格式与哈希文件名。
  - 额外写出 `dist/assembler/manifest.json`：`{ data: './assets/recipes.<hash>.json', quantity: './assets/quantity.<hash>.js', font: ..., builtAt, mode: 'live'|'snapshot' }`，供 Hub 读取。
  - 增加快照兜底：先尝试实时提取；失败且 `--snapshot` 或 `ALLOW_ASSEMBLER_SNAPSHOT=1` 且 `data/snapshot/manifest.json` 存在时，使用快照构建，并在数据 `source.mode='snapshot'`、`source.snapshotCapturedAt` 中标记；否则仍失败退出（不静默用旧数据）。
- `scripts/lib/browser.mjs`：
  - 浏览器路径选择顺序：`process.env.CHROME_PATH` → 本机 Chrome（`C:\Program Files\Google\Chrome\Application\chrome.exe`、`C:\Program Files (x86)\...`）→ 本机 Edge（`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` 等）→ `@sparticuz/chromium`（Linux 兜底）。
  - 使用 `playwright-core` 的 `chromium.launch({ executablePath, headless: true, args })`；不改变 Canvas 渲染逻辑。
- 快照资产：
  - `scripts/capture-snapshot.mjs`：成功构建后把 `dist/assembler/assets/recipes.*.json`、`quantity.*.js`、`font.*.ttf`、`petal-*.png` 复制到 `data/snapshot/` 并写 `manifest.json`（记录来源 URL、SHA-256、抓取时间、文件列表）。
  - `scripts/fetch-live-snapshot.mjs`：无需运行反混淆管线，直接从 `https://zorr.imouto.life/assembler/` 解析 `recipes.*.json`、`quantity.*.js`、字体与全部花瓣 PNG，落盘同一快照格式，用于离线/网络受限时初始化。
  - 实施时先运行实时构建；若依赖/网络失败，运行 `fetch-live-snapshot.mjs` 生成快照并验证 `--snapshot` 构建。

**前端功能（`src/app.js` + 新 `src/recipes.js` 纯函数）**

- 保留参考渲染：`petal-*.png` 瓦片 + 构建期提取的 `quantity.*.js` 数量标签叠加，确保与原站一致；动态读取 `data.slot` 字段。
- 双语：`shared/i18n.mjs` 复制为哈希文件 `i18n.<hash>.js` 并在 app.js 中替换导入；标题、当前/剩余/即将、日期、倍率、搜索、收藏、提醒、快照警告全部走 `t()`。
- 当前配方主卡片：
  - 大图标展示当前配方输入 → 输出、当前剩余时间（每秒刷新）、倍率总数；到整点自动切换槽位。
  - 下方按时间顺序展示一整轮（`data.recipes.length` 条）后续配方，按天分组；当前行高亮。
- 工具栏：
  - 搜索框：按花瓣英文名匹配输入/输出，实时过滤列表并显示“当前/后续命中”。
  - 过滤：`全部 / 仅当前 / 即将 / 收藏`。
  - 材料反查：点击任意花瓣图标，打开/切换到反查面板，列出“产出它的配方”和“消耗它的配方”，点击条目滚动并高亮对应行。
  - 时区：显示本机时区（如 `Asia/Shanghai`），可切换“本地时间 / UTC”，存 localStorage。
- 收藏与提醒：
  - 每条配方可星标收藏（`localStorage['assembler.favorites']`，存配方 id/输出 slug）。
  - 收藏配方即将到来（≤10 分钟）或成为当前时，页面顶部提示；开启浏览器通知后发送桌面通知（需用户点击授权；页面打开期间有效；按槽位去重存 localStorage）。
  - 收藏配方行高亮；Hub 首页也显示当前配方是否收藏。
- 快照警告：`source.mode==='snapshot'` 时顶栏显示“快照数据 / Snapshot data（可能过期）”，并显示抓取时间与来源。
- 数据来源页脚：显示 `source.script`、`fetchedAt`、`sha256` 前 12 位。

**测试**

- 移植 `schedule.test.mjs`、`rendering.test.mjs`、`build.test.mjs` 并调整路径。
- 新增 `apps/assembler/tests/recipes.test.mjs`：搜索、材料反查、收藏切换、快照模式判定、双语倒计时格式。

### 3.4 Spawn 模块 `apps/spawn/`

**移植与改造**

- 复制参考仓库前端到 `apps/spawn/`：`src/*`、`data/catalog.json`、`public/*`、`scripts/build.mjs`、相关测试。
- `scripts/build.mjs`：
  - 输出到根 `dist/spawn/`；继续校验 `catalog.mobs.length===179 && catalog.petals.length===575`（或改为校验 manifest 快照标记，避免未来合法更新被误判；保留“数据变化需显式刷新”的保护，改为读取 `data/assets-source.json` 中记录的期望值）。
  - 用 esbuild 打包 `src/app.js`，可直接导入 `../../../shared/i18n.mjs`；注入 `__CATALOG_URL__`；复制 `sw.js`、`_headers`、`licenses/`；`index.html` 替换资源哈希。
  - 继续使用现有图集与字体（来自参考仓库 `public/assets/`），不重新生成游戏资源。

**双语改造**

- `src/index.html` 中所有静态文案加 `data-i18n*` 属性；顶栏加入语言切换按钮与统一导航（Hub / Assembler / Spawn）。
- `src/app.js` 所有动态文案、规则编辑器提示、通知、掉落弹窗、重启弹窗、空状态、连接状态全部走 `t()`；监听 `zorr:langchange` 重新渲染规则/列表/状态。
- 稀有度/变体/生物/花瓣名称保持英文原名；`Dead by @xxx` 显示为中文“被 @xxx 击杀”/英文 `Dead by @xxx`。

**新增人性化功能**

1. 状态栏与数据概览（`connection-line` 扩展）：
   - 显示 Discord 连接状态、最后消息/刷新/击杀/重启时间、已捕捉总数（刷新/击杀/存活）、回溯进度（如 `回溯 12,345 / 完成`）、未解析告警。
   - 点击“状态/运维”打开运维面板。
2. 快速筛选栏（位于 Live spawns 标题下，独立于通知规则，只影响列表显示）：
   - 文本搜索：生物名、击杀者、事件名。
   - 下拉：稀有度（全部/Common…Unique/未知）、变体（全部/各变体/未知）、类型（全部/刷新/击杀）、存活状态（全部/存活/已击杀）。
   - 日期范围：起始/结束日期（本地日期转 ISO 传给服务端；客户端对已加载数据也过滤）。
   - “仅看收藏”：收藏生物集合存 `localStorage['spawn.favoriteMobs']`；每行生物图标旁有星标按钮可切换收藏。
   - 所有快速筛选持久化到 `localStorage['spawn.quickFilters']`（可选“重置”按钮）。
3. 全量历史加载：
   - 初始快照加载最近 200 条；列表底部显示“已加载 X / 共 Y 条”和“加载更早”按钮。
   - 点击调用 `GET api/history?before=<当前最小 id>&limit=100&<当前筛选参数>`，把结果按 id 降序合并去重（保留死亡终态，不允许旧刷新复活）；直到 `hasMore=false`。
   - 服务端搜索：当用户输入搜索/筛选或点击“搜索全部历史”时调用 `api/history` 带筛选参数，结果替换当前列表并显示“历史搜索结果”，可清除恢复实时流；实时新事件仍按当前筛选插入顶部。
4. 统计面板（`<dialog id="stats-dialog">` 或侧栏）：
   - 窗口切换：`24h / 7d / 全部`；调用 `GET api/stats?window=`。
   - 展示：总刷新/击杀/存活数、刷新最多的生物 Top 10、击杀者排行榜 Top 10（含击杀数）、稀有度分布、变体分布。
   - 实时事件到达时 5 秒防抖刷新（面板打开时）。
5. 导出：
   - “导出 CSV / 导出 JSON”按钮，使用当前快速筛选调用 `GET api/export?format=csv|json&...` 下载；导出内容为完整历史（不是仅已加载行）。
   - 若 API 不可用，降级为客户端导出当前已加载事件。
6. 未知生物/未知字段显示：
   - `matching.js` 的 `validEvent` 接受 `known:false` 事件；新增 `eventMob(catalog,event)`、`eventRarity(catalog,event)`、`eventVariant(catalog,event)` 辅助函数：
     - 已知：走原 catalog。
     - 未知：`mob` 用 `event.mobName`，图标用问号占位瓦片（CSS/内联 SVG，不新增游戏图集帧）；稀有度/变体用 `rarityName`/`variantName` 与灰色样式；显示“未知生物 Unknown”徽标。
   - 掉落列表：未知生物显示“暂无掉落数据”。
   - 规则匹配：`any` 变体规则可匹配未知生物（若稀有度/变体可判定）；`mob`/`petal` 规则不匹配未知生物，避免误报。
7. 击杀信息增强：
   - 行内显示 `Dead by @killer` / `被 @killer 击杀`；若 `damagePct` 存在显示 `· 87.72% 伤害`；若 `killedAt` 存在显示相对时间；无击杀者显示“Dead / 已击杀”。
   - 保留原地死亡行（X 标记 + 删除线，不移动位置，不改 key/id）。
8. 运维面板（`<dialog id="ops-dialog">`）：
   - 频道列表：频道 ID、名称（若可得）、回溯状态（扫描数/是否完成/检查点 oldestId）。
   - 状态：Discord connected、demo 标记、startedAt、lastMessageAt/lastSpawnAt/lastDeathAt/lastRestartAt、cursor、unparsedSpawns/Deaths/Restarts、unknownMobs。
   - 死信表：最近 50 条无法解析的疑似公告（时间、频道、原文摘要、原因），可展开全文。
   - 操作按钮：
     - “重扫最近消息” → `POST api/admin/reconcile`。
     - “重新补全历史” → `POST api/admin/backfill`。
     - “复制诊断信息” → 复制状态 JSON。
   - 非本地/无权限时按钮禁用并提示仅本地模式或管理员可用。
9. 通知与规则保持参考行为，新增双语标题：
   - 刷新：`${name} spawned!` / `${name} 刷新了！`
   - 击杀：`${name} killed by ＠${killer}!` / `${name} 被 ＠${killer} 击杀！`；无击杀者 `${name} was defeated!` / `${name} 已被击杀！`
   - 重启：`1 server restarted` / `1 个服务器重启` 等。

**测试**

- 移植 `matching.test.mjs`、`lifecycle.test.mjs`、`probability.test.mjs`、`restarts.test.mjs`、`selection.test.mjs`、`storage.test.mjs`、`notification-state.test.mjs`、`assets.test.mjs`、`proxy.test.mjs`。
- 新增 `feed.test.mjs`：历史分页合并、筛选参数构造、未知事件辅助函数、收藏筛选、死亡终态合并。

### 3.5 Discord 后端 `bot/`

**配置与启动**

- `.env` 放项目根目录；`bot/main.py` 中 `ENV_FILE = Path(__file__).resolve().parent.parent / ".env"`。
- `.env.example`：
  ```dotenv
  DISCORD_TOKEN=
  GUILD_ID=1331301490538840144
  CHANNEL_IDS=1541811459913416764
  API_TOKEN=
  BOT_HOST=127.0.0.1
  BOT_PORT=8090
  DATABASE_PATH=var/spawns.sqlite3
  STATIC_DIR=dist
  SPAWN_RETENTION=0          # 0 = 不裁剪，完整保留
  CHANGE_RETENTION=0         # 0 = 不裁剪变更日志
  RESTART_RETENTION=500
  BACKFILL_LIMIT=0           # 0 = 全部历史
  RECONCILE_LIMIT=200
  ```
- `resolve_live_config` 校验：`DISCORD_TOKEN` 非空；`CHANNEL_IDS` 至少一个正整数 ID（支持逗号分隔，兼容旧 `CHANNEL_ID`）；`GUILD_ID` 可选。
- CLI：
  - `python bot/main.py --local [--demo]`：本地一体化，默认 `127.0.0.1:8090`，托管 `STATIC_DIR`（`dist/`）并公开 `/spawn/api/*`（仅绑定 loopback）；打开 `http://127.0.0.1:8090/`。
  - `python bot/main.py --serve`：保持参考架构，鉴权 API 监听 `BOT_HOST:BOT_PORT`，供 Worker/nginx 反向代理。
  - 继续支持 `--limit N`、`--no-backfill`、`--rescan`、`-v`、`--demo`；新增 `--reconcile-limit N`、`--backfill-limit N`。
- 依赖：`bot/requirements.txt` 固定 `discord.py-self>=2.0.0`、`python-dotenv>=1.2.4`、`aiohttp>=3.14.5`；README 使用 `.venv\Scripts\python -m pip install -r bot\requirements.txt`。

**多频道读取与完整回溯（`bot/main.py`）**

- `ChannelReader` 改为管理 `channel_ids: list[int]`：
  - `on_ready` 逐个解析频道（`get_channel` → `fetch_channel`），记录 `self._channels: dict[int, Messageable]`；失败的频道记录错误并继续其他频道。
  - `on_message` / `on_message_edit` 判断 `message.channel.id in channel_ids`（若设置 `GUILD_ID` 再校验 guild）；`on_raw_message_edit` 按 `payload.channel_id` 判断并 fetch 最新消息；继续处理缓存/未缓存编辑。
  - `sourceUrl` 用 `https://discord.com/channels/{guild_id}/{channel_id}/{message_id}`；事件携带 `channelId`。
- 回溯（`dump_history`）：
  - 对每个频道从新到旧分页（`channel.history(limit=None, oldest_first=False)`），每页反转后按时间顺序 `ingest(historical=True)`。
  - 断点续扫：`meta` 表保存 `backfill:{channel_id}:oldest_id` 与 `backfill:{channel_id}:complete`；启动时若已有检查点，只扫描 `id > checkpoint` 的新消息；`--rescan` 清空检查点全量重扫；`--backfill-limit N` 限制本次扫描条数；`--no-backfill` 跳过。
  - 每页更新检查点与进度 `service.backfill[channel_id] = {scanned, oldestId, complete, resumed}`；全部频道完成后 `service.backfill_complete = True`。
  - 重启/崩溃后再次启动会从检查点继续，不会漏掉频道历史；已入库事件由 store 幂等去重。
- 启动核对（`reconcile`）：
  - 每个频道拉取最新 `RECONCILE_LIMIT` 条消息（默认 200），重新 `ingest`：捕获离线期间发生的“Mob Defeated!”编辑/击杀者修正/重启编辑；store 保证幂等、死亡终态不复活。
  - 保留参考的 Discord 搜索补全重启公告逻辑（`Server Restarted!`，每频道执行）；搜索结果也进入 `ingest`。
  - `POST /api/admin/reconcile` 触发同一核对任务；`POST /api/admin/backfill` 清检查点并触发全量回溯；同一时间只允许一个后台任务，重复请求返回 `{started:false, reason:"already running"}`。
- 历史回溯期间 API 可立即使用；状态中 `backfillComplete=false`；前端在状态变为 `true` 时自动重新拉取快照/当前列表，确保补齐历史立即可见。

**解析器（`bot/notifier/parser.py`）**

- 保留 catalog 已知名称匹配（`normalized_name` 去除非字母数字）；新增容错：
  - 生成通用刷新正则：
    `^(?:An?\s+)?(?:(?P<variant>[A-Za-z]+)\s+)?(?P<rarity>[A-Za-z]+)\s+(?P<mob>[^\n!]+?)\s+has\s+spawned[!.]?`
    先用 catalog 精确匹配；未命中时：
    - `variant` 若在 catalog 变体表则用其 slug，否则 `variant = normalized_slug(raw)`、`variantName = raw`、`knownVariant=false`；缺省 `normal`。
    - `rarity` 若在 catalog 稀有度表则用 id，否则 `rarity = -1`、`rarityName = raw`、`knownRarity=false`。
    - `mob` 未命中 catalog 时 `mob = normalized_slug(raw)`、`mobName = raw.strip()`、`known = false`；已知时 `known = true`、`mobName = catalog name`。
  - 通用死亡正则：
    `^(?:An?\s+)?(?:(?P<variant>[A-Za-z]+)\s+)?(?P<rarity>[A-Za-z]+)\s+(?P<mob>[^\n!]+?)\s+was\s+defeated(?:\s+by\s+(?P<killer>[@＠][^\n]+?))?(?:\s+with\s+(?P<damage>\d+(?:\.\d+)?)\s*%\s*damage)?\s*[!.]?\s*$`
    保留用户名下划线；`killer` 去掉 `@/＠`；`damagePct = float(damage)` 或 `null`；`killedAt` 用 `edited_at or created_at`。
  - 多行/多事件：继续对每条消息所有文本片段循环，按 `(mob, rarity, variant)` 去重；key 仍为 `{messageId}:{index}`（死亡与刷新同 key，保证原地更新）。
  - 只解析公告：要求文本含 `has spawned` / `was defeated` 或 embed 标题为 `Mob Spawned!` / `Mob Defeated!`；`Server Restarted!` 走重启解析；含 `crafted`/`lobby` 不当作事件。
  - 返回事件新增字段：`channelId`、`mobName`、`rarityName`、`variantName`、`known`、`damagePct`；旧字段全部保留。
  - 无法解析但疑似公告：`SpawnService.ingest` 统计并写入死信表（原文截断 2000 字符、原因如 `unknown_format`、`missing_mob`），不再只增加计数。
- 重启解析保持参考逻辑，增加 `channelId`。

**存储（`bot/notifier/store.py`）**

- Schema v2（自动迁移参考 v1，不重置、不改已有 id/sequence/key）：
  ```sql
  CREATE TABLE spawns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_key TEXT NOT NULL UNIQUE,
    channel_id TEXT,
    mob TEXT, mob_name TEXT, known INTEGER DEFAULT 1,
    rarity INTEGER, rarity_name TEXT,
    variant TEXT, variant_name TEXT,
    type TEXT DEFAULT 'spawn', dead INTEGER DEFAULT 0,
    killed_by TEXT, damage_pct REAL,
    name TEXT, created_at TEXT, killed_at TEXT,
    payload TEXT NOT NULL
  );
  CREATE INDEX spawns_created ON spawns(created_at);
  CREATE INDEX spawns_mob ON spawns(mob);
  CREATE INDEX spawns_killed_by ON spawns(killed_by);
  CREATE INDEX spawns_channel ON spawns(channel_id);
  CREATE TABLE changes (id INTEGER PRIMARY KEY AUTOINCREMENT, spawn_id INTEGER NOT NULL, event_key TEXT NOT NULL, payload TEXT NOT NULL);
  CREATE TABLE restarts (id INTEGER PRIMARY KEY AUTOINCREMENT, event_key TEXT NOT NULL UNIQUE, payload TEXT NOT NULL);
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE dead_letters (
    id INTEGER PRIMARY KEY AUTOINCREMENT, channel_id TEXT, message_id TEXT,
    created_at TEXT, reason TEXT, text TEXT
  );
  ```
- 迁移：检测旧表结构（缺列）→ `ALTER TABLE ADD COLUMN` → 从 `payload` JSON 回填列；保留旧 `changes` 与 `meta`；已有数据库直接可用。
- 保留策略：`retention=0` / `change_retention=0` 不裁剪；>0 时沿用参考按最新 N 行裁剪；`restart_retention` 默认 500。
- 写入：
  - `add_spawn`：重复 key 幂等；已死亡投影不复活。
  - `add_death`：按同 key 原地合并，死亡时间/身份不变，可补全 killer/damage；无对应 spawn 时插入死亡投影（type=death）。
  - `add_restart`：按 key 原地更新。
  - `add_dead_letter`：同 message_id + reason 去重，最多保留 1000 条。
- 查询：
  - `latest(limit, before_id=None)`：按 `id DESC` 分页。
  - `history(filters, before_id=None, limit=100)`：支持 `q`（`name/mob_name/killed_by` LIKE）、`mob`、`rarity`、`variant`、`type`（spawn/death）、`alive`（bool）、`killer`、`channel`、`from`、`to`、`known`；返回 `{events, hasMore, nextBefore, total}`，事件按 `id DESC`。
  - `count(filters)`、`stats(window, channel)`：总数/存活/死亡、Top 生物（`mob_name/name` 计数）、Top 击杀者（非空 `killed_by` 计数，含伤害均值可选）、稀有度/变体分组计数。
  - `export_rows(filters)`：返回完整结果（无分页）。
  - `dead_letters(limit)`；`get_meta/set_meta` 用于频道检查点。
  - `status_counts()`：总刷新、总击杀、存活、最早/最新时间。

**API（`bot/notifier/api.py`）**

- `SpawnService` 新增：
  - `channels: dict[int, {id, name?, backfill:{...}}]`；`backfill_complete`；`unknown_mobs`；`dead_letters` 计数；`tasks` 管理。
  - `status()` 返回参考全部字段 + `channels`、`backfillComplete`、`totalSpawns`、`totalDeaths`、`alive`、`unknownMobs`、`deadLetters`、`retention`、`databasePath`。
  - `ingest(message, *, channel_id=None, historical=False)`：传入 channelId；解析失败写死信；发布事件。
  - `publish(event)` 保持 SSE 广播，慢消费者断开。
  - `request_reconcile()` / `request_backfill()`：由 `main.py` 注入回调（`asyncio.create_task`），返回是否启动。
- 路由（统一挂载 `/api/*` 与 `/spawn/api/*` 别名）：
  - `GET /healthz`（公开）。
  - `GET /api/status`。
  - `GET /api/events?after=&limit=`：`after=0` 快照 `{snapshot:true, reset, cursor, events: latest(limit=200), hasMore, oldestId, total, restarts, status}`；`after>0` 返回 `{snapshot:false, events: after(after), cursor, status}`；过期游标返回快照 `reset:true`。
  - `GET /api/stream`：SSE，`Last-Event-ID`/`after`；首帧 `retry: 5000`；快照事件 `snapshot`（最近 200 + `hasMore/oldestId/total`）；增量 `spawn/death/restart`；心跳 `status`；容量上限 1000；`X-Accel-Buffering: no`。
  - `GET /api/history?before=&limit=&q=&mob=&rarity=&variant=&type=&alive=&killer=&channel=&from=&to=`：分页历史/搜索；返回 `{events, hasMore, nextBefore, total, filters}`。
  - `GET /api/stats?window=24h|7d|all&channel=`：统计结果。
  - `GET /api/export?format=csv|json&...`：完整筛选结果导出；CSV 带 UTF-8 BOM，字段：`key,messageId,channelId,type,dead,mob,mobName,known,rarity,rarityName,variant,variantName,name,killedBy,damagePct,createdAt,killedAt,sourceUrl`；`Content-Disposition: attachment; filename="zorr-spawns-YYYYMMDD.csv"`。
  - `GET /api/dead-letters?limit=50`。
  - `POST /api/admin/reconcile`、`POST /api/admin/backfill`：触发任务，返回 `{started, reason?}`；`--demo` 或未配置回调时返回 409。
- 鉴权：
  - `--serve`：除 `/healthz` 外所有 `/api/*` 必须 `Authorization: Bearer <API_TOKEN>`（参考行为）。
  - `--local`：绑定 `127.0.0.1`（若 `BOT_HOST` 非 loopback 则强制拒绝启动或要求 token），允许同源无 token 访问 `/spawn/api/*`，方便本地浏览器直接使用；`API_TOKEN` 仍用于管理接口校验（若配置）。
- 静态托管（`create_app(..., static_dir=...)`）：
  - `/` → `dist/index.html`；`/assembler/*` → `dist/assembler/*`；`/spawn/*` → `dist/spawn/*`（`/spawn/api/*` 优先走 API 路由）。
  - 安全路径解析（禁止 `..`、隐藏文件、`_` 开头文件）；MIME 类型表；`Cache-Control: no-cache` 用于 HTML，带哈希资源可长缓存；未知路径返回 `dist/404.html` 或 404。
  - 保留参考 `serve.mjs` 仅静态预览，支持 `npm run preview`。

**测试（`bot/tests/`）**

- 移植 `test_spawns.py`、`test_config.py`、`fixtures/discord-lifecycle.json`、`fixtures/server-restarts.json`、`fixtures/probability-reference.json`。
- 新增测试：
  - 未知生物/未知稀有度/未知变体解析并入库、前端可接受。
  - `damagePct` 解析（有/无伤害、用户名下划线、无击杀者）。
  - 多频道配置校验与 `channelId` 写入；`CHANNEL_IDS` 兼容 `CHANNEL_ID`。
  - 历史分页 `before/limit`、筛选 `q/mob/rarity/variant/type/killer/from/to`、统计、导出 CSV/JSON。
  - 保留策略 `0` 不裁剪；旧 v1 数据库迁移保留 id/key/cursor。
  - 回溯检查点保存/恢复；死信记录去重；SSE 快照含 `hasMore/oldestId/total`。
  - 管理接口触发回调与并发拒绝。

### 3.6 统一首页 `apps/hub/`

- 顶栏：品牌 `Zorr Hub`、导航 `首页 / 重组配方 Assembler / 生物刷新 Spawn`、语言切换。
- 两张卡片：
  - **Assembler**：读取 `dist/assembler/manifest.json` → 对应 `recipes.*.json`，用共享 `shared/schedule.mjs`（或复用 `apps/assembler/src/schedule.mjs` 构建时复制）计算当前配方；显示“当前配方：输入 → 输出”文本 + 倒计时 + 收藏标记 + “查看全部配方”按钮。不重复实现 Canvas 图标渲染，避免双份资源。
  - **Spawn**：请求 `/spawn/api/status`（本地/Worker 同源），显示连接状态、最后刷新/击杀时间、已捕捉总数、存活数、回溯进度；失败时显示“未连接 Discord/API”并提供 `/spawn/` 链接。
- 底部说明：数据来源（游戏客户端构建提取 + Discord 公告频道）、免责声明、GitHub 参考仓库归属、双语切换说明。
- 构建脚本 `apps/hub/scripts/build.mjs`：复制 `shared/i18n.mjs`、`shared/format.mjs`、`shared/schedule.mjs`（或 assembler schedule）到 `dist/hub/assets/`，生成 `dist/index.html`；CSS 内联 `shared/theme.css`。

### 3.7 统一构建与脚本

- 根 `package.json`：
  ```json
  {
    "type": "module",
    "engines": { "node": ">=24" },
    "scripts": {
      "build": "node scripts/build-all.mjs",
      "build:assembler": "node apps/assembler/scripts/build.mjs",
      "build:spawn": "node apps/spawn/scripts/build.mjs",
      "build:hub": "node apps/hub/scripts/build.mjs",
      "preview": "node scripts/serve.mjs",
      "test": "node --test apps/assembler/tests/*.test.mjs apps/spawn/tests/*.test.mjs tests/*.test.mjs",
      "test:python": "python -m unittest discover -s bot/tests -p \"test_*.py\" -v",
      "snapshot:assembler": "node apps/assembler/scripts/capture-snapshot.mjs"
    }
  }
  ```
- 依赖沿用参考版本并合并到根 `package.json`：`@babel/* 8.0.x`、`@napi-rs/canvas 1.0.11`、`@sparticuz/chromium 153.0.0`、`playwright-core 1.64.1`、`webcrack 2.16.0`、`zorr-deobfuscator`（固定 GitHub commit tarball）、`esbuild 0.28.2`、`lucide 1.61.0`、`wrangler 4.151.1`、`prettier`（可选）。
- `scripts/build-all.mjs`：
  1. 清理 `dist/`；
  2. 运行 assembler 构建（先 live；失败时若快照存在且允许则 snapshot）；
  3. 运行 spawn 构建 → `dist/spawn/`；
  4. 运行 hub 构建 → `dist/index.html`；
  5. 校验 `dist/index.html`、`dist/assembler/index.html`、`dist/spawn/index.html` 存在；打印配方数、花瓣数、catalog 数量、构建模式。
- `scripts/serve.mjs`：仅静态预览 `dist/`（端口 4173，支持 `PORT`），路径 `/`、`/assembler/`、`/spawn/`，404 回退 `dist/404.html`；不代理 API（需要实时数据用 `bot/main.py --local`）。
- `scripts/build-hub.mjs` 可合并进 `apps/hub/scripts/build.mjs`，根脚本直接调用。

### 3.8 部署文件

- 根 `wrangler.toml`：
  ```toml
  name = "zorr-hub"
  main = "worker/index.js"
  compatibility_date = "2026-10-18"
  workers_dev = true
  preview_urls = false

  [assets]
  directory = "./dist"

  [observability]
  enabled = true
  ```
  注释说明自定义域名需增加 `routes` 并将 `workers_dev=false`；`BOT_API_URL`、`BOT_API_TOKEN` 用 `wrangler secret put` 设置。
- `worker/index.js`：
  - `/spawn/api/events` → `proxy('/api/events')`；`/spawn/api/status` → `proxy('/api/status')`；`/spawn/api/stream` → `proxy('/api/stream', {stream:true})`；其余 `/spawn/api/history|stats|export|dead-letters` 也代理；`/api/admin/*` 不代理（避免公网暴露管理操作，除非显式配置）。
  - 其余请求 `env.ASSETS.fetch(request)`；非 GET 返回 405（静态）；API 代理仅 GET。
- `worker/proxy.js`：移植参考实现，注入 `Authorization: Bearer ${env.BOT_API_TOKEN}`，`BOT_API_URL` 仅允许 HTTPS 或 loopback HTTP，流式响应禁用缓冲。
- `deploy/`：移植并改写参考 VPS 模板为 `zorr-hub.service`（ExecStart 运行 `bot/main.py --serve --limit 0 --rescan?` 注意：服务用默认断点续扫，不每次 rescan；示例 `--serve`）、`nginx.conf.template`（代理 `/spawn/api/` 到 `127.0.0.1:8090`，静态指向 `dist/`），`install-vps.sh` 保持参考逻辑并改为新服务名/路径；README 给出部署步骤。
- `.env.example` 与 `.dev.vars.example` 分开：`.dev.vars` 仅 `BOT_API_URL`、`BOT_API_TOKEN`。

### 3.9 README 与文档

- 根 `README.md`（中文为主，关键标题附英文）：
  - 功能总览与截图/路径说明；
  - 架构图（Discord → bot/SQLite → API/SSE → 前端；游戏客户端 → 构建提取 → Assembler 静态数据）；
  - 快速开始：`npm install`、`npm run build`、`python -m venv .venv`、`.venv\Scripts\python -m pip install -r bot\requirements.txt`、`.venv\Scripts\python bot\main.py --local --demo`（无 token 演示）、填 `.env` 后 `--local`（真实）；
  - 配置项表（`.env`、Worker secrets）；
  - 数据完整性与回溯说明（检查点、重扫、保留策略、死信）；
  - 部署方式（本地一体化 / Worker + VPS）；
  - 数据来源、许可证与免责声明（参考仓库 MIT；游戏图像/数据版权归原方，构建期生成，不纳入 MIT）；
  - 故障排查（Assembler 提取失败 → 快照/`--snapshot`；Discord 登录失败；Chrome 路径 `CHROME_PATH`）。
- 不创建多余文档文件；调研文档保留。

---

## 4. Assumptions & Decisions

1. **项目基线**：用户确认“参考并合并两个仓库 + 人性化功能”；当前目录无旧代码，按上述统一仓库落地，旧调研文档不删除。
2. **Discord 接入**：用户 token（discord.py-self），与参考一致；默认读取参考公告频道 `1541811459913416764`（Guild `1331301490538840144`），支持 `CHANNEL_IDS` 多频道；真实联调需要用户把 `DISCORD_TOKEN` 写入 `.env`，未提供时用 `--demo` 与夹具测试验收。
3. **界面语言**：中英双语，默认中文，切换持久化；游戏专有名词保留英文。
4. **运行方式**：两种都保留；本地一体化是默认体验（Windows 直接运行），Worker + `--serve` 保持参考部署能力。
5. **完整捕捉语义**：
   - “所有生物”= 公告频道中所有刷新/击杀公告，包括 catalog 外的新生物；不是扫描服务器所有频道（但支持多频道配置）。
   - 默认全量保留 SQLite 历史；部署到资源受限环境可通过 `SPAWN_RETENTION`/`CHANGE_RETENTION` 限制。
   - 初始快照只取最近 200 条保证首屏速度，但通过 `hasMore/total` 与 `/api/history` 可访问全部历史，界面可“加载更早”和服务端搜索。
   - 死亡是原消息编辑，按 message ID 精确关联；死亡记录终态不复活；无对应刷新的死亡仍入库。
6. **Assembler 数据**：默认实时构建提取（与参考一致，数据不硬编码）；新增快照兜底用于离线/上游结构变化，快照来源与时间必须显示，避免误认为实时数据。当前线上 55 条配方，构建后以实际提取为准。
7. **Windows 兼容**：Node 使用本机 v26，放宽 engines；Chromium 使用本机 Chrome/Edge，`@sparticuz/chromium` 仅作 Linux 兜底；Python 使用 venv + pip，不依赖 `uv`。
8. **许可证**：参考代码 MIT，保留 LICENSE/THIRD_PARTY_NOTICES；游戏图集/配方/字体属于原权利方，仅在本地/自用场景使用，公开再分发前需自行确认条款。
9. **不引入数据库服务/框架**：继续用 SQLite + aiohttp + 原生前端/esbuild，避免过度工程；不新增 React/Vue/后端框架。

---

## 5. Verification Steps

### 5.1 安装与构建

```powershell
cd d:\TRAE\zorr重构配方
npm install
npm run build
```

验收：
- `dist/index.html`、`dist/assembler/index.html`、`dist/spawn/index.html` 均存在；
- 构建日志显示 Assembler 模式（live 或 snapshot）、配方数/花瓣数、Spawn catalog 数量；
- `dist/assembler/assets/` 含 `recipes.*.json`、`quantity.*.js`、`font.*.ttf`、`petal-*.png`；
- `dist/spawn/assets/` 含 `catalog.*.json`、`app.*.js`、`style.*.css`、图集与字体。

### 5.2 自动化测试

```powershell
npm test
.venv\Scripts\python -m pip install -r bot\requirements.txt
.venv\Scripts\python -m unittest discover -s bot\tests -p "test_*.py" -v
```

验收：
- 移植的参考测试全部通过（Assembler schedule/rendering/build；Spawn matching/lifecycle/probability/restarts/selection/storage/notification/assets/proxy；Python spawns/config）；
- 新增测试通过：未知生物/稀有度/变体、`damagePct`、多频道、历史分页/筛选/统计/导出、迁移与保留策略、回溯检查点、死信、SSE 快照字段、管理接口并发保护、Assembler 搜索/反查/收藏/快照。

### 5.3 本地演示与浏览器验收

```powershell
.venv\Scripts\python bot\main.py --local --demo
```

浏览器打开 `http://127.0.0.1:8090/`：
- Hub 显示 Assembler 当前配方与倒计时、Spawn 连接状态与演示事件统计；
- `/assembler/`：当前配方高亮、倒计时每秒更新、整轮列表、倍率修改、搜索、材料反查、收藏/即将到来提醒、中英切换、时区切换、快照警告（若 snapshot 模式）；
- `/spawn/`：演示刷新事件实时出现、死亡事件原地标记并显示击杀者/伤害、规则与快速筛选、仅看收藏、加载更早、统计面板、导出 CSV/JSON、重启弹窗、运维面板（状态/死信/按钮）、中英切换；
- 切换语言后所有 UI 文案立即切换且刷新页面保持；无控制台报错；窄屏（375px）布局可用。

### 5.4 API/SSE 验证

```powershell
curl.exe http://127.0.0.1:8090/spawn/api/status
curl.exe "http://127.0.0.1:8090/spawn/api/events?after=0"
curl.exe "http://127.0.0.1:8090/spawn/api/history?limit=10"
curl.exe "http://127.0.0.1:8090/spawn/api/stats?window=24h"
curl.exe "http://127.0.0.1:8090/spawn/api/export?format=csv"
curl.exe -N "http://127.0.0.1:8090/spawn/api/stream"
```

验收：快照包含 `cursor/events/restarts/status/hasMore/oldestId/total`；历史分页 `before` 正确翻页；统计与导出包含全量数据；SSE 收到 `snapshot/status` 并在演示事件产生时收到 `spawn/death` 增量；`--serve` 模式下无 Bearer token 返回 401，带 token 返回 200。

### 5.5 真实 Discord 联调（需要用户提供 token）

```powershell
# 在 .env 填入 DISCORD_TOKEN、CHANNEL_IDS（默认参考频道），可选 API_TOKEN
.venv\Scripts\python bot\main.py --local
```

验收：
- 启动日志显示登录账号、监听频道；
- 回溯进度推进到完成，`status.backfillComplete=true`，`totalSpawns` 覆盖历史消息；再次启动从检查点续扫，不重复入库；
- 实时出现新刷新公告后 1-3 秒内页面顶部出现新行；该公告被游戏编辑为 `Mob Defeated!` 后，同一行原地变为死亡状态并显示击杀者/伤害/时间，不新增第二行；
- 运维面板显示频道、回溯、死信计数；若有未知生物，页面显示“未知生物”而不是丢弃；
- 执行 `POST /spawn/api/admin/reconcile` 后状态更新，不产生重复事件。

### 5.6 部署配置验证（可选）

- `npx wrangler dev` 本地验证静态资源与 `/spawn/api/*` 代理（需 `.dev.vars` 配置 `BOT_API_URL=http://127.0.0.1:8090`、`BOT_API_TOKEN`）；
- 检查 `wrangler.toml`、`deploy/` 模板路径与 README 命令一致；不实际部署到用户域名。

---

## 6. 实施顺序（执行清单）

按以下顺序落地，每一步完成即可独立验证，避免最后集中排错：

1. **骨架与共享层**：创建目录、根 `package.json`、`.gitignore`、`.env.example`、`shared/{i18n.mjs,format.mjs,theme.css}`、`LICENSE`、`THIRD_PARTY_NOTICES.md`。
2. **移植参考代码与静态资源**：
   - 临时克隆 `zorr-assembler` 与 `zorr-mob-notifier`，按 §3.1 映射复制 MIT 代码、`apps/spawn/data/catalog.json`、`apps/spawn/public/*`、测试夹具；
   - 保留来源说明，不复制参考仓库的 `.git`、部署密钥、`research/` 私有快照。
3. **Assembler 管线**：
   - 改造 `apps/assembler/scripts/build.mjs` 输出到 `dist/assembler/`，改造 `browser.mjs` 支持 Windows Chrome/Edge；
   - 运行一次实时构建；成功后执行 `capture-snapshot.mjs`；若失败则执行 `fetch-live-snapshot.mjs` 并验证 `--snapshot`；
   - 移植测试并跑通 `npm run build:assembler`。
4. **Discord 后端**：
   - 先改 `bot/notifier/store.py`（v2 schema + 迁移 + 查询/统计/导出），补 Python 测试；
   - 再改 `parser.py`（容错 + `damagePct` + `channelId`）与 `api.py`（分页/历史/统计/导出/死信/管理接口/静态托管）；
   - 最后改 `main.py`（多频道、检查点回溯、核对、`--local`），跑通 Python 测试与 `--demo --local`。
5. **Spawn 前端**：移植并完成双语、快速筛选、加载更早、统计、导出、未知生物、运维面板；跑通 JS 测试与 `--demo --local` 浏览器验收。
6. **Assembler 前端**：完成双语、搜索/反查、收藏提醒、时区、快照警告；跑通 JS 测试与浏览器验收。
7. **Hub 与构建**：实现 Hub 页面、`build-all.mjs`、`serve.mjs`，验证 `npm run build` 产出完整 `dist/`。
8. **部署与文档**：补 `worker/`、`wrangler.toml`、`deploy/`、`README.md`；做最终全量验证（§5.1–§5.4）。
9. **真实 Discord 联调**：等待用户填入 `DISCORD_TOKEN` 后执行 §5.5；未提供时在最终汇报中明确标注“仅演示/夹具验证，真实 token 待用户配置”，不虚报完成。

关键风险与应对：
- `zorr-deobfuscator` GitHub tarball 安装失败或上游脚本结构变化 → 使用 `fetch-live-snapshot.mjs` 快照兜底，UI 显示快照警告。
- Node 26 与 `@napi-rs/canvas` / `playwright-core` 兼容问题 → 优先用本机 Chrome/Edge；必要时在 `apps/assembler` 局部安装参考版本依赖。
- 用户 token 无法登录或频道无权限 → `--demo` 验证全链路，日志给出可操作错误信息，不阻塞其他模块。
- 全量回溯消息量大 → 检查点分页、可 `--backfill-limit` 限流，状态栏显示进度；不因回溯阻塞 API 启动。
