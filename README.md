# ORIGINIUM CALENDAR

为《明日方舟》和《明日方舟：终末地》提供活动抓取、提醒排期与离线时间轴。Python 标准库即可运行，前端没有构建依赖。

## 快速开始

`powershell
Copy-Item config.example.json config.json
python scripts/calendar_reminder.py providers
python scripts/calendar_reminder.py run --dry-run
python scripts/build_timeline.py
`

浏览器打开 web/originium-calendar.html 即可离线浏览。config.json 与 data/ 是本机配置和运行数据，不纳入 Git。

## 项目结构

- providers/：日历数据源适配器
- scripts/：提醒 CLI 与页面构建器
- web/template.html：页面模板（构建脚本读取的 HTML 外壳，注入样式与数据）
- web/styles/app.css：页面样式
- web/scripts/app.js：页面交互与渲染
- web/originium-calendar.html：读取本地缓存生成的单文件页面
- references/：游戏及数据源规则
- docs/：运维与设计说明
- tests/：自动化回归测试

## 开发验证

`powershell
python -m unittest discover -s tests -v
python scripts/build_timeline.py
python scripts/calendar_reminder.py run --dry-run
`

提醒状态和故障处理说明见 [运维说明](docs/operations.md)。视觉决策见 [设计说明](docs/design.md)。

## 设计参考

- [Endfield UI 设计规范](https://icaruszezen.github.io/endfield-ui/design/)
- [Endfield UI 内容页示例](https://icaruszezen.github.io/endfield-ui/?path=%2Fdocs%2F%E7%A4%BA%E4%BE%8B-%E5%86%85%E5%AE%B9%E9%A1%B5--docs)

借鉴其中克制的高亮色、纸面感中性色、清晰层级和紧凑信息布局。游戏品牌图形与具体应用场景遵循本项目已有视觉资产。
