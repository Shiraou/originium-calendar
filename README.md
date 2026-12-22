# ORIGINIUM CALENDAR

为《明日方舟》和《明日方舟：终末地》抓取活动排期、生成去重提醒，并构建可离线浏览的单文件时间轴页面。后端只用 Python 标准库，前端是原生 HTML/CSS/JS，没有第三方运行时依赖。

**在线演示**：<https://shiraou.github.io/originium-calendar/>

## 界面预览

### 时间轴[类型]

同系列活动首尾相接，更新节点跟随所属活动。

![时间轴类型视图](docs/screenshots/timeline-type.png)

### 时间轴[顺序]

每项活动单独一行，按时间顺序展开。

![时间轴顺序视图](docs/screenshots/timeline-order.png)

### 列表

近一个月内结束及未来的活动列表。

![列表视图](docs/screenshots/list.png)

## 功能

- 四个数据源按主备顺序尝试，失败自动切换，全部失败时回退本地缓存快照。
- 默认五个观测点：开始前 1 天、开始当天、结束前 2 天、结束前 1 天、结束当天；同阶段内未发出的旧提醒由新提醒覆盖。
- 归档只增不删，增量窗口外的历史冻结不再重扫，补发窗口内的旧提醒会补齐。
- 单文件页面包含串行/并行时间轴、列表、月历与详情弹窗，支持深浅主题、键盘操作和响应式布局。
- 自动化验证：Python 25 项单元测试、Node 7 项时间轴逻辑测试。

## 环境要求

- Python 3.10 或更高（项目在 3.13 上验证）。
- Node.js 18 或更高，仅运行前端逻辑测试时需要。
- 无需 `pip install` 或 `npm install`。

## 快速开始

```bash
cp config.example.json config.json
python scripts/calendar_reminder.py providers
python scripts/calendar_reminder.py run --dry-run
python scripts/build_timeline.py --open
```

Windows PowerShell：

```powershell
Copy-Item config.example.json config.json
python scripts/calendar_reminder.py providers
python scripts/calendar_reminder.py run --dry-run
python scripts/build_timeline.py --open
```

`providers` 列出已注册的数据源；`run --dry-run` 只计算不写文件；构建脚本把最新缓存内联进 `web/originium-calendar.html`，浏览器打开这个页面即可离线浏览。仓库不包含生成页，克隆后需先运行构建脚本。

正式运行去掉 `--dry-run`，会抓取数据、写出日报与待发送清单、更新提醒状态并清理过期文件。

## 在线页面

<https://shiraou.github.io/originium-calendar/>

仓库通过 GitHub Actions 自动构建发布（`.github/workflows/pages.yml`）：推送到 `main`、每天定时刷新或手动触发时，以 `config.example.json` 作为配置抓取最新数据、构建单文件页面并部署到 GitHub Pages。生成页仍不入库。

为免每次构建都从空缓存冷启动，构建时会从独立的 `data-cache` 分支恢复 `data/cache/` 下的三个公开数据快照（`arknights.json`、`arknights_enrich.json`、`endfield.json`），抓取与词条页精修完成后再把更新后的快照写回该分支。`main` 仍只保存源码与文档，配置、提醒状态、日报与投递清单不会被同步；workflow 通过 `GITHUB_TOKEN` 获得 `contents: write` 权限维护该分支。首次使用前需让远程存在带有初始快照的 `data-cache` 分支（可用本地 `data/cache/` 初始化），缺少该分支时 Actions 会按空缓存运行并在结束后自动创建。

首次使用需在仓库 Settings → Pages → Build and deployment 把 Source 设为 **GitHub Actions**。

## 命令参考

| 命令 | 作用 |
| --- | --- |
| `python scripts/calendar_reminder.py run` | 抓取、排期、写日报与清单、更新状态、清理历史 |
| `python scripts/calendar_reminder.py fetch` | 只更新归档缓存，不生成提醒 |
| `python scripts/calendar_reminder.py list` | 列出全部事件，含历史归档 |
| `python scripts/calendar_reminder.py plan` | 查看排期计划 |
| `python scripts/calendar_reminder.py prune` | 只清理过期的日报、清单与提醒记录 |
| `python scripts/calendar_reminder.py providers` | 列出已注册数据源 |
| `python scripts/build_timeline.py` | 生成单文件页面；加 `--open` 生成后用默认浏览器打开 |

`run`、`fetch`、`list` 支持 `--game <gameId>` 和 `--today YYYY-MM-DD`；`run`、`fetch` 还支持 `--full`，忽略增量窗口强制全量重建归档。退出码：`0` 正常、`1` 降级运行（用了备份源或缓存）、`2` 严重失败（无任何可用数据）。

## 配置

从 `config.example.json` 复制出本地 `config.json`。常用项：

| 键 | 说明 |
| --- | --- |
| `timezone_offset_hours` | 游戏时区，默认 UTC+8 |
| `observe_points` | 开始/结束前后的观测点天数 |
| `late_window_days` | 补发窗口，默认 3 天 |
| `incremental_window_days` | 增量窗口，窗口外的已归档条目冻结 |
| `retention_days` | 日报、清单与提醒记录的保留天数 |
| `channels` | 输出渠道，默认 `console`、`file` |
| `games` | 每个游戏的显示名、启用状态与数据源顺序 |
| `providers` | 各数据源的地址、超时与抓取策略 |

`qq` 渠道由执行 agent 发送，脚本只生成待发送清单，不直接投递消息；投递目标只写在本地配置里，不随仓库发布。数据目录可用环境变量 `CALENDAR_DATA_DIR` 覆盖，默认项目根目录下的 `data/`。

## 项目结构

```text
.
├── .github/workflows/       # GitHub Pages 自动构建与部署
├── config.example.json      # 配置模板
├── providers/               # 四个数据源适配器与公共请求层
├── scripts/                 # 提醒 CLI 与页面构建器
├── web/
│   ├── template.html        # 页面外壳
│   ├── styles/              # 样式源码，按文件名顺序拼接
│   ├── scripts/             # 交互源码，按文件名顺序拼接
│   └── originium-calendar.html  # 构建产物，不入库
├── tests/                   # Python 单元测试与 Node 时间轴测试
├── references/              # 两个游戏的抓取规则与踩坑记录
├── docs/                    # 设计与运维说明，screenshots/ 为界面截图
├── SKILL.md                 # Skill 工作流与框架规则
└── LICENSE                  # MIT 许可证
```

`web/styles/parts/` 与 `web/scripts/parts/` 按文件名顺序拼接后内联进生成页；parts 脚本在 `app.js` 之后执行，通过同名函数声明覆盖基础实现。

## 开发验证

```bash
python -m unittest discover -s tests -v
node --test tests/timeline.test.cjs
python scripts/build_timeline.py
python scripts/calendar_reminder.py run --dry-run
```

## 文档

- [SKILL.md](SKILL.md)：Skill 工作流、框架规则与数据边界
- [运维说明](docs/operations.md)：本地配置、提醒状态与故障处理
- [设计说明](docs/design.md)：视觉规范、时间轴排布与响应式约定
- [明日方舟数据源规则](references/arknights.md)
- [终末地数据源规则](references/endfield.md)

## 参考

- [Endfield UI 设计规范](https://icaruszezen.github.io/endfield-ui/design/)

借鉴其中克制的高亮色、纸面感中性色、清晰层级和紧凑信息布局。数据源为社区或公开接口，与游戏官方无隶属关系。

## 隐私与数据边界

提交源码、文档和测试即可。`config.json`、`data/`（缓存、状态、日报、投递清单）、生成页、备份文件与 Python 缓存都已列入 `.gitignore`，不要强制添加；唯一例外是 GitHub Actions 自动把 `data/cache/` 下的三个公开数据快照同步到独立的 `data-cache` 分支。历史提交的作者邮箱使用 GitHub noreply 地址。

## 许可证

代码采用 [MIT](LICENSE) © 2026 Shira。

本站由《明日方舟》与《明日方舟：终末地》游戏爱好者制作，网站内引用的活动名称、时间及相关文本资料，来自游戏官方公告与公开数据站，仅用于更好地呈现排期信息，其版权属于上海鹰角网络科技有限公司及其关联公司。

除非另有声明，本站其他内容采用[知识共享署名-非商业性使用-相同方式共享 4.0 国际授权（CC BY-NC-SA 4.0）](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans)。
