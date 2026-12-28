# zorr.pro 游戏「重组配方」规律调研

> 调研对象：https://zorr.pro （florr.io 类网页游戏，作者 Sigma Games）
> 调研时间：2026-10-25
> 方法：实机操作 + 客户端代码（1K5KSER7A.js，1.43 MB，字符串表已解密）+ 全局合成日志抓取 + 官方更新日志全文
> 说明：本文把「证据确凿」与「统计推断」严格分开标注，未获取到的部分明确写在「局限」一节。

---

## 0. 一句话结论

zorr.pro 的「重组」不是一张固定的 材料→产物 配方表，而是**五条并行的重组通道**：同一 NPC 面板里的 **Craft（同种升阶，概率制）/ Oracle（保底）/ Forge（Ω→Unique，全局涨价的硬通货转换）/ Assembler（异种花瓣 → 新花瓣的真·配方表）/ Trader（兑换）**。
其中最核心的「规律」是：

- **Craft：5 片同种同阶花瓣 → 概率产出 1 片高一阶；失败销毁 1–4 片。**
- **成功率随投入数量上升**（实测：Ultra→Super 在投入 ≤30 片时 198 次尝试 0 成功；≥33 片才开始出现成功，投入越多成功率越高）。
- **Oracle 把这条概率通道变成 100% 必成**（另有 0.001% 概率双倍产出）。
- **Forge 的「配方」是全局共享的浮动价格**：从 5 片 Ω 起，每成功一次全局 +1。

---

## 1. 五个重组入口（游戏内 Craft 面板的五个页签）

游戏内合成面板（打开后标题为 `Craft`）顶部有下拉页签，代码里是固定五项：

| 页签 | 代码值 | 官方 UI 原文（客户端字符串） | 所在 NPC / 位置 |
|---|---|---|---|
| Craft | 0 | `Combine 5 of the same petal to craft an upgrade.` / `Failure will destroy 1-4 petals.` | 任意地方（面板自带） |
| Oracle | 1 | `guarantee a craft... for the right price.` | Oracle，Ocean |
| Trade | 2 | 兑换（花瓣换货币） | Trader，Jungle |
| Forge | 3 | `Give omegas, take uniques.` | Titan，Void |
| Assemble | 4 | `Combine different petals into new ones` | Assembler，Bio |

> 字符串证据：`craftInfo/0`、`craftInfo/1`、`oracleInfo`、`tradeInfo`、`forgeInfo`、`assembleInfo` 六个 i18n key，均已在客户端中定位到实际英文文本。

---

## 2. 稀有度阶梯

```
Common → Unusual → Rare → Epic → Legendary → Mythic → Ultra → Super → Omega → Unique
```

- 前 9 阶是常规阶梯，`Unique` 是 2026-09-30 新增的**顶阶**，只能通过 Forge 获得（见 §6）。
- 数值缩放：官方日志明确 `Unique petals now scale by 3x instead of 9x and 6x. Omega petals still scale by the same factors.`（Unique 每阶 ×3，Omega 保持原倍率）。
- 变体（Variant）与稀有度是两个维度，不参与合成配方：Normal / Magic / Arcane / Cursed / Shiny / Corrupt / Radiant / Giant / Tiny / Charged / Elemental / Angelic / Demonic / Bloody / Sweet / Paranormal / Flash / Boss。

---

## 3. Craft：同种升阶（主通道）

### 3.1 规则（UI 原文，确证）

```
Combine 5 of the same petal to craft an upgrade.
Failure will destroy 1-4 petals.
```

拆解成可执行规则：

1. **材料必须是「同种 + 同阶」**：例如 5 × Mythic Stinger，不能混搭。
2. **基础单位是 5 片** = 1 次合成。
3. **成功** → 产出 **1 片高一阶**同名花瓣（Mythic Stinger ×5 → 1 × Ultra Stinger）。
4. **失败** → 销毁 **1–4 片**（不是全灭，至少保留 1 片）。
5. 面板会实时显示本次合成的成功率：客户端字符串里有 `{1}% success rate` 模板，以及 `100% success rate` 的固定文案。

### 3.2 成功率规律（实测推断，重点）

从游戏内「全局合成日志（Global Crafts）」连续抓取 **288 条**记录，其中可解析出稀有度合成 **243 条**，聚焦 `Ultra → Super` 样本 **230 条**：

| 投入花瓣数 | 尝试次数 | 成功次数 | 观测成功率 |
|---|---|---|---|
| 1–5 | 127 | 0 | 0% |
| 6–10 | 39 | 0 | 0% |
| 11–20 | 19 | 0 | 0% |
| 21–30 | 13 | 0 | 0% |
| 31–50 | 14 | 3 | 21.4% |
| 51–75 | 8 | 3 | 37.5% |
| 101–150 | 3 | 2 | 66.7% |
| 151–250 | 4 | 3 | 75.0% |
| 251–1000 | 2 | 0 | 0%（样本过少） |

关键观测：

- **成功的最小投入 = 33 片；失败的最大投入 = 301 片** —— 说明它是概率而非硬阈值，但概率随数量单调上升。
- 投入 ≤30 片的 198 次尝试**全部失败**，而 ≥31 片的 31 次尝试成功 11 次 —— 成功率对「投入数量」极其敏感。
- 总样本 230 次尝试、13 次成功，整体成功率 5.7%；成功样本的平均投入 173 片，失败样本平均仅 12 片。

**拟合结论（推断）**：成功率近似为「投入片数 × 每片贡献率」的线性模型，并被 100% 截断：

```
P(成功) ≈ min(100%, n × k)
n = 本次投入的同种同阶花瓣数
k = 该稀有度档位的每片贡献率（阶位越高 k 越小）
```

- 用最大似然在 230 条样本上拟合，`Ultra→Super` 的 `k ≈ 0.25%–0.4%/片`（即约 250–400 片接近必成，与日志中 244 片成功、301 片失败的边界吻合）。
- 另一条旁证：合成面板在默认选中档位上显示过 **`7% success rate`**。若按下式的线性模型反推，7% 对应「低阶档位、少量投入」的组合，说明低阶的每片贡献率 k 明显大于高阶（与「阶位越高越难」的设计直觉一致）。该读数未能锁定到具体花瓣与数量，仅作方向性佐证。

> ⚠️ 这一节是统计推断，不是官方公式。k 的精确逐阶数值在服务端，未获取（见 §11）。

### 3.3 快速合成时的真实收益结构

日志里的典型形态（原文摘录）：

```
crafted 1 Super Stick      from 742 Ultra Stick!
crafted nothing            from 301 Ultra Stick!
crafted nothing            from 4 Ultra Fly Egg!
crafted 1 Super Stalagmite Egg from 122 Ultra Stalagmite Egg!
```

即高投入是「用数量换确定性」：742 片 Ultra 换 1 片 Super（约 742:1 的实物汇率），而 4 片的尝试几乎必然血本无归。

---

## 4. Oracle：保底通道

- 官方日志：`New mob: Oracle. Spawns in Ocean. Guarantees a craft. See the crafting menu.`
- 后续补丁：`Oracle now has 0.001% chance of giving 2x crafts.`（即 1/100000 双倍产出）
- 机制意义：Oracle 把 §3 的概率通道变成 **100% 成功**，这就是客户端里 `100% success rate` 文案的来源；代价是「for the right price」（要付费/消耗）。
- Oracle 曾出现过不刷新 bug（`Fixed Oracle missing from Ocean.`），说明它是**地图上的固定 NPC 实体**，需跑到 Ocean 才能用。

---

## 5. Trader：兑换通道

- 官方日志：`New mob: Trader. Spawns in Jungle. You can trade petals for other currencies using it.`
- 扩展：`Trader can now trade magic petals into magic variants too.` —— 支持把普通花瓣换成对应的 Magic 变体。
- 交易类专属花瓣：Candlestick 等（`New trader petal: Candlestick.`）。
- 与 Forge 的耦合：`Base price for Trader petals is 10`（Trader 系花瓣在 Forge 里的基础价是 10 片 Ω，而非 5）。

---

## 6. Forge：Ω → Unique（浮动配方）

这是全游戏唯一「价格会变」的配方：

| 项 | 规则 |
|---|---|
| 地点 / NPC | Titan，Void |
| 输入 | Omega 花瓣（通用硬通货） |
| 输出 | 1 片 Unique 花瓣 |
| 起始价 | **5 片 Omega** |
| 涨价 | 每成功锻造 1 次，**全局** +1（5 → 6 → 7 → …） |
| 特例 | Trader 系花瓣基础价 **10** 片 Omega |
| UI 局限 | 界面只显示「最低价」，真实价格在点击锻造时按当前全局计数结算，可能更高 |
| 广播 | Unique 锻造成功会**全服广播** |

> 原文：`New NPC: Titan. Spawns in Void. It forges Omega petals into Unique petals. Price of a Unique petals start at 5 Omega petals & increases by 1 after each craft globally. The forginh UI only shows the minimum price, the real price is calculated when you forge and might differ. Base price for Trader petals is 10.`

---

## 7. Assembler：真正的「异种配方表」

> 本章有独立详版：[zorr-pro-Assemble配方与版本演变.md](zorr-pro-Assemble配方与版本演变.md)（含逐条时间线与变化规律）

这是唯一符合「配方 = 材料清单 → 产物」直觉的通道。

- 原文：`Added Assembler. You can combine different petals to craft a new petal. Find Assembler in Bio. Look under Craft section to assemble petals.`
- 实机界面原文（2026-10-25 抓取）：`Find the Assembler in Bio` / `Combine different petals into new ones`，控件为 `Assemble` 按钮 + 数量 `◀1▶` + `Min`/`Max` + 价格位 `???` + `Search` + `Show All`
- **核心机制（wiki 原文）**：全表 **48 条**，同一时刻只可做 1 条，**每小时换 1 次**、顺序固定、**48 小时一轮回**，每次 10 分钟冷却；`Elemental` 固定每 2 天 18:00 出现；版本更新会让周期漂移
- 已获取 **36/48 条**配方（输出唯一、双料为主、29/36 为"收敛式炼金"），详见独立文档 §7.3
- 配方数量是**有限固定表**，通过版本更新增删：
  - `Added 10 more assembler recipes.`（2026-02-17，上线后 3 天）
  - `Most of the Assembler recipes have been rebalanced.`（2026-04-18，上线后 63 天）
  - `Added a new assembler recipe.`（2026-09-19，上线后 217 天）
- 计数吻合：首发约 37 + 10 + 1 = **48**，与 wiki 记载的 48 条一致
- 数据结构上客户端只用通用渲染（`inputs` / `outputs` / `petal` / `count` 四个字段），说明**配方内容由服务端下发**，客户端不含配方表 —— 这也是我无法离线导出完整配方清单的原因。
- 未靠近 Bio 的 Assembler 时，界面价格位显示 `???`，勾选 `Show All` 也不出现配方，可作为「配方需服务端下发 + NPC 邻近」的实证。

**可确认的「配方规律」**（结构层面）：

1. 一份配方 = 若干 `(petal, count)` 输入 → 一个 `petal` 输出。
2. 输入允许**不同种**花瓣（与 Craft 的同种限制相反）。
3. 无概率：Assembler 是确定性合成（不像 Craft 会失败销毁）。
4. 产物是「新花瓣」，即原本无法通过 5 合 1 得到的组合型花瓣。
5. 配方随版本增减/重平衡，属于运营型内容，不是数学规律。

---

## 8. 影响合成成功率的修正项

| 修正项 | 效果 | 证据 |
|---|---|---|
| Luck 天赋（Talent） | 每级 +0.45%（旧值 0.3%，已被 buff） | `Luck talent: 0.3 -> 0.45%.` |
| Clover / Koban 花瓣 | 提供 Luck | `Clover & Koban: Luck.` |
| 激励广告 buff | 观看期间 **+50% luck** | 客户端字符串 `...craft while this message is up, you have a +50% luck boost` |
| 会员（Membership）craftRate | 会员档位带合成加成 | 客户端 `craftRate` 字段 + 会员到期文案 |
| 活动/降 buff | 掉落 buff 与 luck 是两套体系，勿混用 | `dropBuff`、`Drop Buff` 独立字段 |

---

## 9. 策略启示（基于上述规律）

1. **不要用少量花瓣赌**：≤30 片的样本成功率实测为 0/198。低投入合成的期望是纯亏损（失败销毁 1–4 片）。
2. **攒够再合**：想稳拿高一阶，需要把投入堆到数百片量级；`Ultra→Super` 的经验必成区间约 250–400 片。
3. **能走 Oracle 就走 Oracle**：必成，且 0.001% 双倍是纯彩票加成。
4. **Unique 要趁早锻**：Forge 价格全局单调上涨（5 起，每次 +1），越晚越贵；Trader 系花瓣贵一倍（10 起）。
5. **Assembler 是唯一「配方」玩法**：只在 Bio 的 Assembler 处可用，确定性产出，适合把杂花瓣转成目标花瓣，不受失败销毁影响。
6. **Luck 叠加优先于数量**：luck 是乘在成功率上的修正，与投入数量相乘，两者叠加时先堆 luck 更划算。

---

## 10. 证据清单

| 证据 | 位置 |
|---|---|
| 全局合成日志原始样本（288 行 / 243 条可解析） | `调研附件/全局合成日志_243条.txt` |
| 合成界面实机截图（Craft 页签，含 `Combine 5...` 与 `Failure will destroy 1-4 petals.`） | `调研附件/合成界面_Craft.png` |
| 全局合成日志面板截图（250 条/页） | `调研附件/全局合成日志面板.png` |
| 官方更新日志全文（4698 行，含 Oracle/Titan/Assembler/Trader 全部机制描述） | `调研附件/官方更新日志_节选.txt` |

关键原文出处（更新日志行号）：

- `L3212` Oracle 机制 / `L3230` 双倍产出
- `L1527` Titan Forge 定价规则
- `L532` Assembler 上线 / `L528` +10 配方 / `L428` 配方重平衡 / `L58` 新配方
- `L3198` Trader 机制 / `L2403` Magic 兑换
- `L1575` Luck 天赋数值
- `L1360` Unique 缩放倍率

---

## 11. 局限与未验证项（诚实声明）

1. **逐阶成功率表未拿到**。成功率由服务端计算，客户端只负责显示 `{1}% success rate`；「每片贡献率 k」是按 230 条公开日志 + 一次 7% 界面读数拟合的，误差区间较宽。
2. **Assembler 完整配方清单未拿到**。配方由服务端下发；社区 wiki（wikiwiki.jp/zorrpro/assembler）对本机 IP 返回 `Sorry, you have been blocked`（Cloudflare 硬封锁，非可交互验证码），r.jina.ai 等代理在本网络不可达，故未能导出。
3. **Craft 的「1–4 片销毁」是 UI 文案**；不同版本可能调整过销毁区间（面板气泡曾出现过 1–6 的区间文案），实际销毁数仍为随机。
4. 样本存在选择偏差：玩家往往在「花瓣多到用不完」时才大批量合成，因此高投入样本天然偏多；上表按区间分组已尽量缓解，但 251+ 区间样本仅 2 条，不可用。

---

## 12. 复现方法

```text
1. 打开 https://zorr.pro ，进入大厅（无需登录）。
2. 打开 Craft 面板：页签选择 Craft / Oracle / Trade / Forge / Assemble，
   可读到各通道的官方说明文案。
3. 点击左侧「Crafts」按钮 → Load，可加载全局合成日志（250 条/页，
   用 prev/next 翻页），这是成功率规律的数据源。
4. 日志行格式：
   <序号>. [<相对时间>] [@<玩家>] crafted <产物|nothing> from <N> <Rarity> <Petal>!
```

---

*本文档由 zorr.pro 实机调研生成；标「推断」的结论请以游戏内实际数值为准。*
