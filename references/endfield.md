# 明日方舟：终末地 · 数据源与提醒规则

本文是《明日方舟：终末地》日历的完整规则说明，把原先分散的 ef-cal 与 akedata 两份
笔记合并成一份。跨游戏通用的框架规则（观测点、同阶段覆盖、归档与增量更新、去重）见
`SKILL.md`；《明日方舟》的对应规则见 `arknights.md`。

---

## 一、数据源优先级

`config.json → games.endfield.providers`：

| 顺序    | provider_id | 角色 | 事件数 | 说明                              |
| ----- | ----------- | -- | --- | ------------------------------- |
| 1（默认） | `ef-cal`    | 主源 | 84  | 社区维护的版本日历公开 API，含卡池与未来版本        |
| 2（备份） | `akedata`   | 备份 | 117 | 游戏数据表 TableCfg，权威但只有活动/玩法粒度，无卡池 |

框架**取第一个成功的源**，不做多源合并。`ef-cal` 连不通或返回 0 条才切 `akedata`，
两个都失败再回退 `data/cache/endfield.json` 快照。

> 两源不可互替：`ef-cal` 有卡池（operator/arsenal 33 条）、`akedata` 没有；
> `akedata` 有更细的玩法条目（作战演练、签到、申领分列），`ef-cal` 会归并成一条。
> 所以切到备份源时，卡池提醒会整体消失，这是预期的。

---

## 二、主源 `ef-cal`

```
GET https://ef-cal.mogujun.icu/api/v1/events
```

只读、免密、`Access-Control-Allow-Origin: *`、`apiVersion: 1`。实测 200 / 68 KB。

### 查询参数

| 参数            | 默认    | 说明                                                       |
| ------------- | ----- | -------------------------------------------------------- |
| `version`     | `all` | `all` / 版本键（`version-5`）/ 版本号（`5`）                       |
| `category`    | `all` | 逗号分隔 `operator`、`arsenal`、`permanent`、`limited`、`update` |
| `status`      | `all` | `all` / `upcoming` / `live` / `ended`                    |
| `from` / `to` | 无     | RFC 3339 时间，区间**相交**语义，`from` 须早于 `to`                   |

本 skill **不带参数取全量**，在本地按日期排期。原因：服务端 `status` 有最多约 1 分钟的
CDN 缓存延迟（`s-maxage=60`），自己算更稳。分类过滤也在本地做
（`games.endfield.categories`，默认空 = 不过滤）。

### 响应结构

- `source.mode`：`origin`（上游正常）/ `partial`（部分缺失已本地补齐）/
  `fallback`（上游不可用，全用仓库内置数据）。**不能只看 HTTP 200，要看这个字段**。
  非 `origin` 时脚本标记 `degraded`，日报里会说明，但不阻断。
- `data.activeVersionKey`（版本键，用作 `version` 展示）、`data.versions[]`（9 个版本，
  最新 `version-9`「一周年庆」2027-01-22）、`data.events[]`。

事件字段（28 个）：`id`、`title`、`category`、`start`/`end`、`displayEnd`、`status`、
`permanent`、`startUnknown`、`startLabel`/`endLabel`、`milestone`、`overlayFor`、
`related`、`poolId`/`poolKind`、`versionKey`、`image`、`description`、`sourceNote` 等。

### ⚠️ 时间偏移混用

同一响应里 `+00:00`（卡池类 33 条）与 `+08:00`（人工整理类 37 条）混用，两者表示同一时刻。
必须**时区感知解析**再统一换算到 UTC+8，不能当字符串比较。

### ⚠️ `displayEnd` 不是结束时间

它只是让常驻活动条在版本分割线处收束。排期只用 `end`。

### 四类事件（必须分开处理）

| 形态                                                     | 处理                                                                                                                                 |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `end` 有值                                              | 普通区间事件，正常排 start + end 观测点                                                                                                         |
| `end` 为空 + `permanent=true`                           | 真常驻，永远保留，只发「开始」                                                                                                                   |
| `end` 为空 + `permanent=false` + `milestone=true`（内容更新） | **点事件**：`end = start`，`observe=["start"]`，当天即终点，过了增量窗口即冻结进历史                                                                        |
| `end` 为空 + `permanent=false` + 非点事件                   | **只有开始时间**：看 `endLabel` / `description` / `sourceNote` 判断。文案写明「常驻开放 / 长期开放 / 无限时」等 → 标为常驻（`permanent=true`，无结束时间）；否则（如「恣游申领」：结束为「锻砧、行囊与蜜糖」之后第 2 个特许寻访结束时）按正常活动处理，保留原 category，结束时间暂定为 **本次数据更新时刻 + 30 天**，每次抓取重新计算并顺延 |

第三类是之前踩过的坑：旧代码写 `permanent=bool(raw.permanent) or end is None`，
把点事件强行当常驻 → 永不进入过期过滤 → 永远堆在日历里（例如 `「密境行者」活动内容更新`
2026-08-26 那条）。现在按点事件处理：

```python
end = start          # 当天即终点
observe = ["start"]  # 只要开始观测点，避免同日再发一条「结束当天」
```

这样它到点就结束（`end = start`），过了增量窗口即冻结进历史不再重扫，且当天仍会正常提醒。

第四类常见例子：

- `「密境行者」新空间组「画外遗光」`（`permanent=true` 或文案「常驻开放」）→ 常驻，`end=""`。
- `「恣游申领」`（arsenal，`endLabel` 是相对描述）→ 正常申领活动，`end = 抓取时刻 + missing_end_rolling_days`（默认 30 天）；`stats.rollingEnd` 计数。
- 每次 `fetch` / `run` 都会重算这条 `end`，因此只要持续更新，它就始终处于活跃窗口（结束日 = 更新日 + 30 天）。
- 相对结束时间的临时占位说明**不写进 `note`**（详细介绍仍取 `description`，见下节）。

`overlayFor` 存的是父活动 id，脚本会翻成标题写进 `note`
（如「缘缘庄客栈」内容更新 → `note: 「缘缘庄客栈」 的内容更新`）。

### 脏数据

`end <= start` 视为坏数据，**直接丢弃并计入 `bad_time`**。旧代码是 `end = None`
（退化成常驻），同样会永久滞留。当前实测 0 条，属防御性处理。

### `startUnknown`

2 条「新版本预热签到活动」标了 `startUnknown=true`，`startLabel` 是
「待官方公布（海报标注为 ??）」。时间仍是可用值，但**可能被上游修订**；脚本把
`startLabel` 写进 `note`，并把条数计入 `stats.startUnknown`。

### 详细介绍（`note`）

`note` 是详情弹窗里的「详细介绍」，按以下顺序拼接（非空项用 `；` 连接）：

1. 内容更新节点的父活动归属：`{overlayFor 对应标题} 的内容更新`（保留给层级识别用）；
2. `startUnknown` 的 `startLabel`（如「开始时间待官方公布」）；
3. **上游 `description`**（活动/卡池说明，如「恣游申领」→「六星概率提升为甜美交易（长柄武器）。其余可出现的六星为扶摇、骁勇、J.E.T.、爆破单元、楔子、昔日精品。」）；
   只有 `description` 为空时才退回 `sourceNote`（来源说明+网址，网址会在页面构建时被清洗掉）。

相对结束时间的临时规则（`missing_end_rolling_days`）只影响 `end`，**不写进 `note`**。

### 实测记录

| 项目  | 结果                                                                                                               |
| --- | ---------------------------------------------------------------------------------------------------------------- |
| 响应  | 200，68 KB，`source.mode=origin`                                                                                   |
| 事件数 | 84（卡池 33：operator 16 + arsenal 17；非卡池 51：limited 26、permanent 22、update 3）                                       |
| 状态  | ended 52 / live 17 / upcoming 15                                                                                 |
| 耗时  | Vercel 冷启动 25.4s；CDN 命中后 1.0–2.2s（本次实测 5.9s）                                                                     |
| 错误码 | 非法 status → 400 `INVALID_STATUS`；`from≥to` → 400 `INVALID_RANGE`；POST → 405；不存在的 version → 400 `UNKNOWN_VERSION` |
| 缓存  | `public, max-age=0, s-maxage=60, stale-while-revalidate=300`；错误响应 `no-store`                                     |
| 限流  | 每 IP 60 次 / 60 秒，超限 429 + `Retry-After`，按函数实例独立计数                                                                |

### 数据来源

规范版本与卡池来自抽卡主站公开接口；人工活动依据罗德岛蜜饼工坊的「向渊行」非官方时间轴整理。
**社区非官方服务，与官方无隶属关系。**

---

## 三、备份源 `akedata`

```
页面（SPA 外壳）  https://www.akedata.wiki/?plugin=v3_activity
数据域           https://data.akedata.wiki/{tableCfgPath}/TableCfg/{表名}.json
版本清单         https://data.akedata.wiki/manifest.json
```

### 为什么不能直接抓页面

页面返回的是 SPA 外壳（~29 KB），内容区初始只有
`<div class="ake-ui-state" data-state="loading">`，**静态 HTML 里没有任何活动时间**。
必须走底层 TableCfg 数据表。

### 定位过程（站点改版后按此重走）

1. `/plugin/v3_activity.html`（1655 B）加载顺序：
   `v3-table-data.js` → `window.AKEV3.activate('activity')` → `module-overview.js` → `activity.js`
2. `v3-table-data.js` 的 `activityManifest(version)` 是「活动总览」的取数函数：
   ```js
   const [activities, tags, times] = await Promise.all([
       table('ActivityTable', version), table('ActivityTagTable', version),
       table('TimeRangeTable', version)
   ]);
   const range = times[row.timeId]?.timeRangeList?.[0] || {};
   openTime: range.openTime || '', closeTime: range.closeTime || ''
   ```
3. `activity.js` 里还有一份旧版 v2 路径 `fetch('/public/CH/activity/manifest.json')`，
   **线上已 404**，不要用。
4. `ake-data-source.js` 的 `classify/resolveUrl` 把 `/public/TableCfg/*` 重写到数据域：
   `https://data.akedata.wiki/{tableCfgPath}/{表名}.json`
5. `tableCfgPath` 来自 `manifest.json → versions[].tableCfgPath`，
   当前 `latest = 1.6.4@11262943-8`。

脚本会按 `latest` 优先、`publishedAt` 倒序探 3 个候选版本，用能否成功取下
`ActivityTable` 作为可用性判据。

### 实际请求

```
GET https://data.akedata.wiki/manifest.json
GET .../TableCfg/ActivityTable.json         (200,  183 KB)
GET .../TableCfg/ActivityTagTable.json      (200,    4 KB)   ← 仅 include_tags=true 时取
GET .../TableCfg/TimeRangeTable.json        (200,  151 KB)
GET .../TableCfg/I18nTextTable_CN.json      (200,   13 MB)   ← 大头，超时给 90s
```

### 活动名要 hydrate

`ActivityTable[id].name` 形如 `{"id": 6461326166989544316, "text": ""}`——原始表里
`text` 全为空。站内 `hydrate()` 的做法：

```js
if (hasOwn(value,'id') && hasOwn(value,'text') && !value.text)
    value.text = i18n.localized?.[String(value.id)] || i18n.chinese?.[String(value.id)] || '';
```

即按 `id` 查 `I18nTextTable_CN`。脚本已复刻，实测 117 条活动名**全部解析成功**。

⚠️ `id` 是 19 位整数，超过 JSON 安全范围。`base.py` 的 `http_get` 用正则把
`"id":<16位以上数字>` 先转成字符串再 `json.loads`，否则精度丢失会对不上 i18n 表。

> 该正则只在响应 < 128 KB 时启用（13 MB 的 i18n 表跳过，避免无谓开销）。

### 时间语义

- 格式 `YYYY/M/D H:mm:ss`，**月日时不补零**（`2026/11/5 4:00:00`）。
- 时区 UTC+8（`monumentPeriodData` 里的 `parseTime` 显式拼 `+08:00`，可佐证）。
- `closeTime` 为空 = 常驻（117 条里 16 条）。
- `end <= start` 视为脏数据，**直接丢弃**（与 ef-cal 一致，不再退化成常驻）。

### `timeRangeList` 多段怎么办

117 条里有 **101 条**的 `timeRangeList` 含 2~3 个「open/close 都非空」的区间。
实测这些是**同一活动的时区/平台变体**（例如 `2026/3/12 6:00` 与 `2026/3/11 17:00`），
而且**第一个区间总是 `closeTime` 最大的那个**（101/101 验证成立）。

所以规则就是：**取第一个 open/close 都非空的区间**；没有完整区间时退而取第一个有
`openTime` 的（`closeTime` 记空 = 常驻）。不要取最小值、也不要合并。

### 已知现象

- **同名多条**：`协议重连`×3、`烟火生缘`×2（10-15→11-26 与 11-26→常驻）、`理智补给`×8。
  它们 `startDate` 不同，去重键含 `startDate`，不会互相覆盖。
- **常驻活动很多**（16 条，如「唤醒签到」「每周事务」「密境行者」），只发开始观测点。

---

## 四、两源对照

|      | ef-cal                     | akedata           |
| ---- | -------------------------- | ----------------- |
| 事件数  | 84                         | 117               |
| 卡池   | ✅ operator 16 + arsenal 17 | ❌ 无               |
| 粒度   | 粗（「墨分诸彩」引入活动）              | 细（签到/作战演练/申领分列）   |
| 标题风格 | 带书名号与类型后缀，「丰碑留名 · 魔林」      | 裸名，「丰碑留名·魇林」      |
| 未来覆盖 | 到 `version-9`（2027-01）     | 到约 2026-11-26     |
| 常驻   | 10                         | 16                |
| 请求量  | 1 次 68 KB                  | 1 + 3 次 ≈ 13.3 MB |

### 跨源去重（别名机制）实测

标题集合**完全相同的有 0 个**，全靠 `canonical_key` 的子串别名兜：

- 84 个 ef-cal 事件中，**25 个（30%）**&#x80FD;和 akedata 对上同一个键
- 典型桥接：「墨分诸彩」引入活动 ↔ 墨分诸彩、「卡莉的芳菲童话」拍照活动 ↔ 卡莉的芳菲童话、
  「丰碑留名 · 刻影」↔ 丰碑留名·刻影（空格和「」被 `norm_title` 归一掉）
- 对不上的主要是**粒度差异**（ef 的「「明曜申领」」在 akedata 里没有对应条目；
  akedata 的「作战演练」「万物有灵签到」在 ef-cal 里被并进主活动）

⚠️ **已知硬伤**：`「丰碑留名 · 魔林」`（ef-cal）vs `丰碑留名·魇林`（akedata）——**魔/魇 不是同一个字**，
归一化后互不为子串，别名匹配不上。切到备份源时这一条会重新提醒一次。

⚠️ **顺序依赖**：别名表是运行时学习的，根节点取决于是哪个源先跑。
若主备切换，个别多期活动（如「理智补给」多期）的去重键可能变化，导致一次重复提醒。
这是现有设计的固有代价，重发一次后会稳定。

---

## 五、提醒规则（终末地特有）

结合 `SKILL.md` 的 5 个观测点：

| 事件形态      | `permanent` | `observe`   | 产生的观测点                                    |
| --------- | ----------- | ----------- | ----------------------------------------- |
| 区间事件      | false       | 不设（全部）      | 开始前 1 天 / 开始当天 / 结束前 2 天 / 结束前 1 天 / 结束当天 |
| 真常驻       | true        | 不设          | 只有开始前 1 天 / 开始当天（无 end，end 侧自动跳过）         |
| 点事件（内容更新） | false       | `["start"]` | 只有开始前 1 天 / 开始当天                          |
| 只有开始 + 相对结束描述 | false     | 不设（全部）      | 同区间事件；`end` 每次更新为抓取时刻 + 30 天，因此结束观测点会随更新顺延 |

- **归档 vs 活跃窗口**：全部记录都进归档（只增不删，页面展示用），但 `active_window()`
  的提醒只看未结束或 `endDate ≥ 今天 − late_window_days(3)` 的条目。点事件因为
  `endDate = startDate`，所以过了补发窗口就不再参与提醒——这正是它和「常驻」的关键区别。
- 常驻事件**永远在活跃窗口内**，也不产生结束提醒。

---

## 六、配置项

`config.json → providers.ef-cal`：

| 键                           | 默认                                         | 说明                                |
| --------------------------- | ------------------------------------------ | --------------------------------- |
| `endpoint`                  | `https://ef-cal.mogujun.icu/api/v1/events` | 接口地址                              |
| `timeout`                   | `40`                                       | 秒；冷启动 25s，别给太小                   |
| `missing_end_rolling_days`  | `30`                                       | 只有开始时间且结束为相对描述的活动，临时结束时间 = 抓取时刻 + 该天数 |

`config.json → providers.akedata`：

| 键              | 默认                                             | 说明                                                       |
| -------------- | ---------------------------------------------- | -------------------------------------------------------- |
| `page_url`     | `https://www.akedata.wiki/?plugin=v3_activity` | 仅作溯源记录，不参与抓取                                             |
| `manifest_url` | `https://data.akedata.wiki/manifest.json`      | 版本清单                                                     |
| `timeout`      | `90`                                           | 秒；`I18nTextTable_CN` 有 13 MB                             |
| `include_tags` | `false`                                        | 是否额外取 `ActivityTagTable` 填 `category`（117 条 × 多 tag，收益低） |

`games.endfield.categories` 默认 `[]`（不过滤）；填了则按 `category` 白名单过滤。

---

## 七、已知限制与排查

**ef-cal 是社区服务**，可能整体挂掉或长期不更新。看 `source.mode`：
一直 `fallback` 说明上游已经不可用、返回的是仓库内置快照，此时数据会越来越旧。

**akedata 会随游戏版本变**。`version-1.6.4@11262943-8` 变了就要重新走一遍「定位过程」；
`ActivityTable` 的 key 前缀（`activity_*`、`CharacterGuide_*`）也可能增删。

**排查顺序**：

```bash
# 1. 数据源是否注册
python scripts/calendar_reminder.py providers

# 2. 主源能否抓到（看 stats: ok / bad_time / permanent / permanentByLabel / rollingEnd / point / startUnknown）
python scripts/calendar_reminder.py fetch --game endfield

# 3. 具体条目的时间对不对
python scripts/calendar_reminder.py list --game endfield
```

- `stats.ok` 明显小于 `total` → 大量条目缺时间或时间被丢弃，多半是上游字段改名
- `stats.startUnknown` 变多 → 上游开始时间还没定，属正常
- 切到 `akedata` 后卡池提醒消失 → 预期行为，不是 bug
