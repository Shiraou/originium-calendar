---
name: originium-calendar
description: ORIGINIUM CALENDAR: fetch Arknights and Endfield event calendars, generate deduplicated reminders, and build a standalone offline timeline page. Use when working on this repository, updating event data, previewing reminders, or rebuilding the page.
---

# ORIGINIUM CALENDAR

本地项目，管理《明日方舟》和《明日方舟：终末地》的活动日历。仓库结构与开发入口见 [README.md](README.md)，运维细节见 [docs/operations.md](docs/operations.md)，两个游戏的采集规则见 [references/](references/)。

## 适用场景

- 抓取或更新活动数据，检查数据源是否注册、主源是否可用。
- 预览提醒结果，或正式生成日报与待发送清单。
- 重建离线页面，验证时间轴排布。
- 排查时间偏移、归档冻结、跨源去重等问题。

## 前置条件

从项目根目录运行，Python 3.10 或更高。前端逻辑测试需要 Node.js 18 或更高。首次使用把 `config.example.json` 复制为 `config.json`。

## 框架规则

### 观测点

默认在活动开始前 1 天、开始当天、结束前 2 天、结束前 1 天、结束当天各生成一次提醒，由 `observe_points` 配置。同一阶段内尚未发出的旧提醒会被新提醒覆盖，避免改期后重复投递。

### 主备与回退

每个游戏按 `games.<id>.providers` 的顺序尝试数据源，取第一个成功的结果，不做多源合并。前一个失败（含返回 0 条）才切下一个；全部失败时回退 `data/cache/<gameId>.json` 快照，并标记降级。退出码 `1` 表示降级、`2` 表示无任何可用数据。

### 归档与增量

抓取结果合并进全量归档，历史只增不删，供页面展示。日常更新只扫描活跃窗口：已归档且结束日早于「今天 − `incremental_window_days`」的条目视为冻结历史，数据源直接跳过。提醒只在活跃窗口上计算，即未结束或结束日在 `late_window_days` 内。`--full` 忽略增量提示做一次全量重建。

### 去重与新建游戏

提醒状态记录在 `data/state/reminder_state.json`，删除它会重置去重记录。新增游戏或数据源只需修改 `providers/` 与 `config.json`，提醒主程序不用改。

## 工作流

1. 用 `providers` 确认数据源注册状态。
2. 用 `fetch` 更新归档；需要补齐全部历史简介时加 `--full`。
3. 用 `run --dry-run` 预览当天提醒，确认无误后再去掉 `--dry-run` 正式运行。
4. 用 `build_timeline.py` 把最新缓存内联进单文件页面。
5. 改动排期逻辑后跑 Python 与 Node 两套测试。

## 命令

```bash
python scripts/calendar_reminder.py providers
python scripts/calendar_reminder.py fetch --game arknights
python scripts/calendar_reminder.py run --dry-run
python scripts/build_timeline.py
python -m unittest discover -s tests -v
node --test tests/timeline.test.cjs
```

`fetch`、`run`、`list` 支持 `--game <gameId>` 与 `--today YYYY-MM-DD`；`fetch`、`run` 支持 `--full`。`build_timeline.py --open` 生成后用默认浏览器打开。

## 配置与数据边界

`config.json` 与整个 `data/` 目录只留在本地，不纳入 `main`。GitHub Actions 构建时会把 `data/cache/` 下的 `arknights.json`、`arknights_enrich.json`、`endfield.json` 三个公开数据快照自动同步到独立的 `data-cache` 分支：先恢复缓存再抓取，构建后写回更新；配置、提醒状态、日报与投递清单不会进入该分支。`run` 会写出 `data/outbox/<日期>.md` 日报和待发送清单，并更新去重状态；`--dry-run` 不写文件也不写状态。构建页面只读缓存，不抓取数据、不发送提醒。

`qq` 渠道由执行 agent 读取待发送清单后投递，脚本本身不发送消息。投递目标只写在本地配置中，不要提交到仓库。数据目录可用环境变量 `CALENDAR_DATA_DIR` 覆盖。

## 故障排查

- 页面缺少活动：先查游戏启用状态与 `providers` 注册状态。
- 数据源失败：看运行日志中的降级标记与缓存 `fetchedAt`，避免把旧快照当成新数据。
- 明日方舟活动结束日反复变动：查词条页解析缓存 `data/cache/arknights_enrich.json` 的命中情况与 `stats.pageMissed`。
- 终末地卡池提醒消失：通常是主源切到了备份源，备份源不含卡池，属预期行为。

更细的排查顺序见两份数据源规则：[明日方舟](references/arknights.md)、[终末地](references/endfield.md)。
