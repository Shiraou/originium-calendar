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

## Git 与隐私

提交源码、文档和测试即可。不要强制添加本机配置、提醒状态、QQ outbox、缓存、备份或生成页面。推送前确认仓库地址与公开范围。
