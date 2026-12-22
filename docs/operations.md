# 运维说明

## 本地配置与数据

项目根目录的 config.json 基于 config.example.json 创建。QQ 投递目标只写入本地配置。Git 忽略 config.json、整个 data/ 运行目录和生成的 web/originium-calendar.html。

提醒历史与缓存保存在 data/。迁移时保留整个目录，尤其不要删除 data/state/reminder_state.json，否则去重记录会重置。构建页面只读缓存，不抓取数据或发送提醒。

## 常用命令

```powershell
python scripts/calendar_reminder.py providers
python scripts/calendar_reminder.py run --dry-run
python scripts/calendar_reminder.py fetch
python scripts/build_timeline.py
python -m unittest discover -s tests -v
```

run 会抓取数据、生成 outbox、更新提醒状态并按保留策略清理旧结果。预览请优先使用 --dry-run。配置外部投递渠道前，先理解本机发送流程的边界。

## 故障处理

- 页面缺少活动时，检查游戏启用状态和 providers 注册状态。
- 数据源失败时程序会回退缓存。查看运行日志与 fetchedAt，避免将旧缓存误判为新数据。
- fetch --full 会强制重建完整归档。不要对真实数据目录运行会覆盖状态的实验。
- 页面日期按 timezone_offset_hours 解释，默认 UTC+8。

## GitHub Actions 缓存分支

`.github/workflows/pages.yml` 在构建前从远程 `data-cache` 分支恢复 `data/cache/arknights.json`、`arknights_enrich.json`、`endfield.json`，抓取完成后把更新后的快照写回该分支（仅内容变化时提交）。这样 runner 不会每次都以空缓存启动，避免 wiki 返回 HTTP 567 限流时历史活动缺少简介、分段与兑换截止，也无需把缓存放进 `main`。

- 该分支只包含上述三个数据快照，不包含 `config.json`、提醒状态、日报或投递清单。
- workflow 需要 `contents: write` 权限，提交身份为 `github-actions[bot]`；推送只指向 `data-cache`，不会再次触发 `main` 的构建。
- 远程缺少 `data-cache` 分支时会按空缓存构建，并在结束时自动创建；也可用本地 `data/cache/` 中的文件手工初始化一次，作为历史资料的初始种子。
- 日常 `fetch` 仍只精修进行中或结束宽限期内的活动，历史简介依赖初始种子与每次回写逐步累积；若怀疑缓存丢失，可查看 `data-cache` 分支最新提交与构建日志中的 `enrichFromCache`、`pageMissed`。

## Git 与隐私

提交源码、文档和测试即可。不要强制添加本机配置、提醒状态、QQ outbox、缓存、备份或生成页面；CI 同步公开数据快照到 `data-cache` 分支是唯一例外。推送前确认仓库地址与公开范围。
