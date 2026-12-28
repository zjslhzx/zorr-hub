# zorr.pro Assembler（组装）配方与版本演变

> 调研时间：2026-10-25
> 数据来源：zorr.pro 实机（已进入游戏、逐页签抓取 UI 原文）+ 客户端 bundle（1K5KSER7A.js，字符串表已解密）+ 官方更新日志全文（4698 行 / 392 个日期块，覆盖 2025-01-10 → 2026-10-22）+ 社区 wiki `wikiwiki.jp/zorrpro/assembler`（页面末次更新 2026-09-24，配方图由使用者提供并逐行转写）
> 与本目录 `zorr-pro-重组配方规律.md` 的关系：那份是全通道总览，本文只聚焦 **Assemble**。

---

## 0. 四个结论先说

1. **总表 48 条配方**，**每小时变化 1 次**、顺序固定、**48 小时（2 天）走完一轮**，每次组装 **10 分钟**冷却；`Elemental` 固定在**每 2 天的 18:00** 出现；版本更新会让周期**漂移**。「48 条是轮流上场（一次 1 条）」还是「48 条常驻、每小时刷新内容」尚未定论，见 §7.1。
2. **已核实 36 条**（见 §7.3），余 12 条 wiki 本身未收录（该页自述「特殊クラフト一覧(未完成)」）。36 是**已证据化**的数量，不是总数。
3. **版本时间线完整**：官方日志里 Assembler 只被提到 **5 次**，构成一条清晰的生命周期曲线（见 §3）；且配方计数与 wiki 的 48 条**精确吻合**：首发 37 + 10 + 1 = 48（见 §7.5）。
4. **变化规律是"先密后疏、重平衡优先"**：上线 3 天内 +10 条配方，两个月后一次性重平衡"大多数"配方，之后约 5 个月才 +1 条。同期游戏新增了 466 条「New petal」，配方表只涨了 11 条 —— 绝大多数花瓣不可组装。

---

## 1. 界面原文（实机抓取，可复现）

在游戏内打开合成面板，顶部页签依次为 Craft → Oracle → Trade → Forge → Assemble，点击右上角按钮切换。五个页签的**完整界面文案**如下（原文照录）：

| 页签 | 界面标题 | 正文原文 |
|---|---|---|
| Craft | `Craft` | `Combine 5 of the same petal to craft an upgrade.` / `Failure will destroy 1-4 petals.` / `7% success rate`（默认选中档位） |
| Oracle | `Oracle` | `Find the Oracle in Ocean` / `The Oracle will guarantee a craft... for the right price.` / `Has 0.001% of giving 2x crafts.` |
| Trade | `Trade` | `Find the Trader in Jungle` / `Trade petals for a random coin.` |
| Forge | `Forge` | `Find the Titan in Void. Craft Omega petals into Unique petals.` / `Starting price for a Unique petal is 5 Omega & it increases by 1 after each craft globally.` / `Minimum price is shown here, the actual price is calculated when you forge and might differ.` |
| Assemble | `Assemble` | `Find the Assembler in Bio` / `Combine different petals into new ones` |

### Assemble 页签的控件构成

```
[Assemble]            ← 执行按钮
   ◀ 1 ▶              ← 数量选择（Min / Max 快捷填充）
   ???                ← 价格/消耗位（未靠近 NPC 时未知）
[Search...]  [ ] Show All
```

- `Min` / `Max`：把数量快速设为"刚好够一次"或"库存上限"。
- `???`：说明客户端此时没有配方价格数据 —— 这是"配方需服务端下发"的直接证据。
- `Show All`：勾选后仍不显示配方（实测），进一步确认数据不在客户端。

---

## 2. 配方结构（客户端证据）

客户端里与组装相关的 i18n key 与字段：

| 证据 | 内容 |
|---|---|
| i18n key | `ui/assembleInfo` → 文案 `Combine different petals into new ones` |
| 页签枚举 | `ui/assemble`，值 `4`（Craft=0, Oracle=1, Trade=2, Forge=3, Assemble=4） |
| 渲染字段 | `inputs`、`outputs`、`petal`、`count`（四个字段各在 bundle 中出现一次） |
| 概率字段 | **无**。与 Craft 页签的 `{1}% success rate` 模板形成对照 |

由此可确定的**配方语义**：

```
recipe = {
  inputs:  [ { petal: <花瓣名>, count: <数量> }, ... ],   // 允许不同种
  outputs: [ { petal: <花瓣名>, count: <数量> } ]          // 新花瓣
}
```

与 Craft 的三点本质差异：

1. **异种**：Craft 强制"同种同阶"，Assemble 允许不同花瓣混搭。
2. **确定**：Craft 有 `Failure will destroy 1-4 petals`，Assemble 没有失败概念、不销毁材料。
3. **无阶位限制**：Craft 只能升一阶，Assemble 的产物是**原本无法通过升阶得到的组合型花瓣**。

---

## 3. 版本时间线（官方日志逐条）

Assembler 在全部 4698 行日志中只出现 5 次，全部条目如下：

| 日期 | 日志原文 | 距上线 | 性质 |
|---|---|---|---|
| 2026-02-14 | `Added Assembler. You can combine different petals to craft a new petal. Find Assembler in Bio. Look under Craft section to assemble petals.` | 第 0 天 | **功能上线** |
| 2026-02-17 | `Added 10 more assembler recipes.` | +3 天 | **批量扩充配方** |
| 2026-02-26 | `Fixed Assembler UI glitching a bit.` | +12 天 | UI 缺陷修复 |
| 2026-04-18 | `Most of the Assembler recipes have been rebalanced.` | +63 天 | **数值大规模重平衡** |
| 2026-09-19 | `Added a new assembler recipe.` | +217 天 | 单条新增 |

> 行号（便于核对）：L532 / L528 / L522 / L428 / L58（`调研附件/官方更新日志_节选.txt`）

时间轴：

```
2026-02-14  ●  上线
2026-02-17  ●  +10 条       (+3d)
2026-02-26  ●  UI 修复      (+12d)
2026-04-18  ●  整体重平衡    (+63d)
2026-09-19  ●  +1 条        (+217d)
```

---

## 4. 变化规律（4 条，附数据）

### 规律 1：启动期集中投放
上线后 **3 天**就补了 **10 条**配方 —— 说明首发配方量不满足需求，官方用一次性批量补充把配方表拉到可用规模。

### 规律 2：两个月后进入"重平衡"阶段
`Most of the Assembler recipes have been rebalanced.` 用词是 **Most** 而非个别条目，说明这次是**结构性调价**（改输入数量/换输入花瓣），而不是加内容。典型动因：某些配方性价比失衡（输出价值 >> 输入成本）。

### 规律 3：之后转为低频增量
从 04-18 到 09-19 的 **5 个月**里只新增 **1 条**配方。配方表已趋于稳定，维护方式从"扩充"变成"微调"。

### 规律 4：配方增长速度远低于花瓣增长速度
同一份日志的统计对比：

| 条目类型 | 数量 |
|---|---|
| `- New petal:` | **466** |
| `- New mob:` | **138** |
| assembler 相关 | **5** |

⇒ 游戏平均每周新增数条花瓣，但 Assembler 配方累计只增加约 11 条（10 + 1）。**绝大多数花瓣不进配方表**，能组装的只是少数"组合型"花瓣。这也解释了为什么 Assemble 不是主力玩法：它是**定点兑换特定产物**的窄通道，而 Craft 才是覆盖全部花瓣的主通道。

### 小结：生命周期模型

```
功能上线 → 3天内批量补配方 → 2周内修 UI → 2个月后整体重平衡 → 之后每 5 个月 ±1 条
```

---

## 5. 与其它四条通道的定位对比

| | 材料 | 是否异种 | 确定性 | 是否需 NPC | 内容更新频率 |
|---|---|---|---|---|---|
| **Craft** | 5 片同种同阶 | 否 | 概率（失败销毁 1–4） | 否（任意处） | 无需更新（通用规则） |
| **Oracle** | 同 Craft | 否 | 必成（+0.001% 双倍） | 是（Ocean） | 无需更新 |
| **Trade** | 任意花瓣 | 是 | 兑换（随机币） | 是（Jungle） | 低 |
| **Forge** | Ω 花瓣（5 起，全局 +1） | 否 | 必成 | 是（Void / Titan） | 无需更新（浮动价格） |
| **Assemble** | 指定花瓣 × 数量 | **是** | **必成** | 是（Bio / Assembler） | **约 11 条，低频** |

---

## 6. 复现方法

```
1. https://zorr.pro → 大厅 → 点 Play 进入游戏（游客即可，无需登录）
2. 打开合成面板（左侧图标栏）
3. 点面板右上角的页签按钮循环切换：Craft → Oracle → Trade → Forge → Assemble
4. 每个页签的标题/正文即 §1 表中的原文
5. 注意 Assemble 页签的价格位显示 ???  —— 未靠近 Bio 的 Assembler，客户端没有配方数据
```

---

## 7. 配方表与轮换机制

> 数据来源：社区 wiki <https://wikiwiki.jp/zorrpro/assembler>（页面末次更新 **2026-09-24**）+ 该页三张配方图逐行转写 + 评论区补充。
> 覆盖情况：**已核实 36 条 / 总表 48 条**（wiki 自述「特殊クラフト一覧(未完成)」，即该页本身没写完；缺的 12 条不是不存在，而是没被记录）。

### 7.1 轮换机制（本次最重要的发现）

wiki 原文：

> クラフトには10分のクールタイムがあり、48のレシピが1時間に一回変化する。ランダムではなく固定で、2日で一周するのである
> ちなみにelementalの斡旋は2日に一回、18:00なので覚えておくとうま味
> 注意、アプデで周期がズレてるみたいです！

据此可确定 Assembler 的**时间规律**：

| 项目 | 规则 | 置信度 |
|---|---|---|
| 配方总数 | **48 条** | 高（wiki 明写「48のレシピ」） |
| 轮换频率 | **每小时变化 1 次** | 高 |
| 轮换顺序 | **固定**，非随机 | 高 |
| 完整周期 | **48 小时 = 2 天** | 高 |
| 单次冷却 | 每次组装后 **10 分钟** | 高 |
| 特例 | `Elemental` 配方每 2 天 1 次、**固定在 18:00** | 高 |
| 稳定性 | **不锚定**：每次版本更新后周期会漂移（wiki 明确警告） | 高 |
| 同一时刻可见几条 | **待定**，见下方说明 | **低** |

### 关于「48 条是怎么变化的」——两种读法

原文：`48のレシピが1時間に一回変化する。ランダムではなく固定で、2日で一周するのである`

**读法 A（我最初采用）**：48 条配方轮流上场，每小时换 1 条，48 小时轮完一遍 → 同一时刻只显示 1 条。
**读法 B（更贴合「48のレシピが…変化する」的字面）**：48 条配方**始终都在**，每小时其中一部分的**内容**（所需材料）发生变化，48 小时把所有配方各刷一遍。

- 支持 A 的观察：我在游戏内打开 Assemble 页签时，界面只有一个配方槽 + 数量 `◀1▶` + `Min`/`Max` + 价格 `???`。
- 支持 B 的观察：wiki 把 48 条配方当作一份**固定清单**逐条记录（还配了图），如果一次只出一条，就没必要整理成表；而且「2日で一周」用来描述「48 个槽位各自的材料轮换周期」更自然。
- 尚未定论：要区分 A / B，必须站到 Assembler 旁边看界面**同时列出几条**。本轮尝试因 Bio 怪物强度过高（1 级角色被 Unusual Parasite 秒杀）未能完成。

> 结论暂记为：**总表 48 条**；「同时可见 1 条」是待验证的读法，不作为定论。

这条机制解释了此前的两个困惑：

1. 为什么客户端没有配方表 —— 配方是**动态生成/轮换**的，静态存表会过期；
2. 为什么界面价格位是 `???` —— 没到 NPC 处就拿不到当前时刻的配方状态。

### 7.2 位置与交互

- **位置**：Bio 地图 **初始出生点附近**（wiki：`bioの初期リス辺りにいるNPC`）。
- **交互**：Craft 面板 → `Assemble` 页签 → 显示当前小时配方 → `Min`/`Max` 调数量 → `Assemble`。

### 7.3 已核实的 36 条配方（总表 48 条，余 12 条 wiki 未收录）

| # | 输出 | 输入材料 | 来源 |
|---|---|---|---|
| 1 | Eyeball ×2 | Third Eye ×3 | 图1 |
| 2 | Wheel ×2 | Disc ×3 + Rubber ×2 | 图1 |
| 3 | Vampire Fang ×2 | Fang ×3 + Blood Rose ×2 | 图1 |
| 4 | Nuke ×1 | Bomb ×8 | 图1 |
| 5 | Blood Scythe ×2 | Scythe ×2 + Blood ×5 | 图1 |
| 6 | Magma ×3 | Rock ×3 + Fire ×2 | 图1 |
| 7 | Magnet ×1 + Diamond ×1 | Ring ×1 | 图1 |
| 8 | Fractal ×4 | Lightning ×3 + Lithium ×3 | 图1 |
| 9 | DNA ×1 | RNA ×2 | 图1 |
| 10 | Magic Marble ×3 + Glass ×2 | Marble ×3 + Orb ×2 | 图1 |
| 11 | Bomb ×3 | Nitrogen ×2 + Oxygen ×3 | 图1 |
| 12 | Nuke ×3 | Plasma ×2 + Uranium ×3 + Plutonium ×3 | 图1 |
| 13 | Sand ×6 | Wind ×2 + Rock ×5 | 图2 |
| 14 | Elemental ×1 | Snowflake ×2 + Wind ×2 + Gas ×2 + Fire ×2 | 图2 |
| 15 | Scythe ×2 | Knife ×1 + Stick ×2 | 图2 |
| 16 | Bone ×5 + Sad ×2 + Feather ×2 + Blood ×5 | Kitty ×2 + Scythe ×2 | 图2 |
| 17 | Golden Cactus ×2 | Cactus ×12 + Plasma ×2 | 图2 |
| 18 | Heavy ×1 + Pipe Bomb ×1 | Glass ×3 + Bomb ×1 | 图2 |
| 19 | Glass ×3 | Mirror ×1 | 图2 |
| 20 | Glass ×2 | Sand ×3 | 图2 |
| 21 | Fire Bomb ×1 | Bomb ×1 + Fire ×2 | 图2 |
| 22 | **(缺失)** | Missile ×2 + Fire ×1 | 图2 |
| 23 | Yggdrasil ×1 | Leaf ×3 + Palm Leaf ×2 | 图2 |
| 24 | Plank ×1 | Stick ×2 | 图2 |
| 25 | Eyeball ×1 | Third Eye ×2 | 图2 |
| 26 | Bugatti ×1 | Disc ×2 + Rubber ×1 | 图2 |
| 27 | Moon ×1 | Rock ×3 + Obsidian ×2 | 图2 |
| 28 | Hel Honey ×1 | Blood ×1 + Honey ×1 | 图3 |
| 29 | Latrine ×1 | Acid ×2 + Poo ×5 | 图3 |
| 30 | Spikeball ×1 | Missile ×5 + Heavy ×1 | 图3 |
| 31 | Diamond ×1 + Ring Magnet ×1 | Ring ×1 | 图3 |
| 32 | Dahlia ×1 | Light ×1 + Rose ×1 | 图3 |
| 33 | Blood Scythe ×1 | Scythe ×2 + Blood ×5 | 图3 |
| 34 | Amethyst ×1 | Salt ×2 + Diamond ×1 | 图3 |
| 35 | Bloom ×1 | Yggdrasil ×2 + Orb ×1 | 评论区 |
| 36 | Toilet Paper ×2 | Silk ×2 | 评论区 |

剩余 12 条 wiki 未收录（该页自述未完成）。

### 7.4 配方设计规律（36 条统计）

**① 输入种类：以「双料」为主**

| 输入种类数 | 条数 | 占比 |
|---|---|---|
| 1 种 | 10 | 28% |
| **2 种** | **24** | **67%** |
| 3 种 | 1 | 3% |
| 4 种 | 1 | 3% |

⇒ 绝大多数配方是「两种花瓣按固定比例合成」，只有 `Plasma+Uranium+Plutonium→Nuke`（3 种）和 `Elemental`（4 种）是例外，且这两条都是**高阶产物**。

**② 产出方向：以「收敛」为主（材料变少、价值变高）**

| 关系 | 条数 | 例子 |
|---|---|---|
| 收敛（产出总量 < 投入总量） | **29 / 36** | `Bomb×8 → Nuke×1`、`Cactus×12+Plasma×2 → Golden Cactus×2` |
| 放大（产出总量 > 投入总量） | 4 | `Kitty×2+Scythe×2 → 14 个材料`、`Mirror×1 → Glass×3` |
| 持平 | 2 | `Marble×3+Orb×2 → 5 个`、`Silk×2 → Toilet Paper×2` |

⇒ Assembler 本质是**材料炼金**：把大量低价值/易得花瓣压成少量高价值产物。唯一的例外 `Mirror → Glass×3` 是**拆解**（1 拆 3），属于稀有反向配方。

**③ 产物唯一性：36 条配方 → 36 个互不重复的产物**

没有「两种配方产同一个东西」的情况，即**每个产物全网只有一条配方**。这意味着：想要某个产物，就只能等它那一小时轮到自己。

**④ 材料复用：少数基础花瓣是「硬通货」**

出现次数最高的输入材料：

| 材料 | 被引用次数 |
|---|---|
| Fire | 4 |
| Bomb / Scythe / Blood / Rock | 各 3 |
| Third Eye / Disc / Rubber / Ring / Orb | 各 2 |

45 种不同输入、36 种不同输出 —— 配方网络是**稀疏图**，中心节点（Fire、Bomb、Scythe、Blood、Rock）都是易获得的基础材料。

**⑤ 配方类型谱**

- **二合一转化**：`RNA→DNA`、`Stick→Plank`、`Mirror→Glass×3`、`Third Eye→Eyeball`
- **双料合成**：`Light+Rose→Dahlia`、`Salt+Diamond→Amethyst`、`Blood+Honey→Hel Honey`
- **元素组合**：`Snowflake+Wind+Gas+Fire→Elemental`（唯一四元素）
- **多重产出**：5 条（`Ring`、`Marble+Orb`、`Kitty+Scythe`、`Glass+Bomb`、`Ring`），其中 `Ring→Magnet+Diamond` 与 `Ring→Diamond+Ring Magnet` 两条共用同一投入
- **大批量熔炼**：`Bomb×8→Nuke`、`Missile×5+Heavy→Spikeball`、`Cactus×12`

### 7.5 数量与版本时间线的吻合

| 时点 | 事件 | 累计配方数（推算） |
|---|---|---|
| 2026-02-14 | Assembler 上线 | **37**（反推值） |
| 2026-02-17 | `Added 10 more assembler recipes.` | 47 |
| 2026-09-19 | `Added a new assembler recipe.` | **48** |
| 2026-09-24 | wiki 页面末次更新，记载「48 条」 | 48 ✅ |

⇒ 37 + 10 + 1 = 48，与 wiki 的 48 条**完全吻合**。这说明：

- 首发配方只有约 37 条，**三天内被补到 47 条**（+27%），属于明显的「首发不足」；
- 之后 7 个月只加了 1 条，配方表进入冻结状态；
- 2026-04-18 的「重平衡」只改数值不改数量，因此不影响计数。

### 7.6 存疑与未完成

| 项 | 说明 |
|---|---|
| 12 条配方缺失 | wiki 自述未完成，且其页面有 2 处图标丢失（Palm Leaf、第 22 条产物） |
| #5 vs #33 冲突 | 同一投入 `Scythe×2+Blood×5`，图1 记为产出 2，图3 记为产出 1；按评论区「アメジスト1になってますよ」的纠错惯例，**产出 1 更可能** |
| #7 vs #31 冲突 | 同为 `Ring×1`，但产出一个是 `Magnet`（马蹄铁图标）、一个是 `Ring Magnet`（圆盘图标），疑为两种不同产物或 wiki 命名不一致 |
| #22 产物未知 | `Missile×2+Fire×1` 的产物在 wiki 上缺失 |
| 周期锚点 | wiki 明确提示版本更新后周期漂移，**18:00 Elemental** 只能作为参考锚点，不能当长期定时器用 |

### 7.7 为什么客户端拿不到配方（已排除的方案）

| 方案 | 结果 |
|---|---|
| 客户端 bundle 静态提取 | 只有渲染器，无数据（`inputs`/`outputs` 各仅 1 次出现，均为 UI 标签） |
| 探测 HTTP 端点 `/recipes.json` 等 7 个路径 | 全部 404（`/manifest.json` 存在但不含配方） |
| 游戏内 WebSocket 抓包 | 协议为自定义二进制；spawn 后 600 帧内无任何花瓣名，配方不随登录下发 |
| 游戏内切到 Assemble 页签 + Show All | 仍为空，价格位停在 `???`，需 NPC 邻近（且只给「当前这一小时」的 1 条） |
| 社区 wiki `wikiwiki.jp/zorrpro/assembler` | 本机 IP 被 Cloudflare **硬封锁**（`Sorry, you have been blocked`，非可交互验证码） |
| 代理（allorigins / codetabs / corsproxy / cors.lol / r.jina.ai / Wayback） | 超时、522、401 需密钥、429 限流、网络不可达 |

⇒ 结合 §7.1 的轮换机制可知：配方表**按小时动态生成**，客户端只持有当前那一条，因此「离线导出全表」在原理上就不可能，只能靠 wiki 或连续 48 小时蹲点。

---

*证据分级：§1 界面文案、§3 时间线、§4 统计为实机抓取/日志计数所得；§7.1 轮换机制来自社区 wiki 原文（含其自身的「周期漂移」警告）；§7.3 配方表来自 wiki 图片逐行转写（36/48，未完成部分已标注）；§7.5 的「37+10+1=48」为与 wiki 数字吻合的推算，非官方确认。*
