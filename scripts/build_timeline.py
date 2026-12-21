#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""根据 data/cache/<gameId>.json 生成活动总览页面（单文件 HTML）。

用法：
  python scripts/build_timeline.py            # 重新生成 web/originium-calendar.html
  python scripts/build_timeline.py --open     # 生成后用默认浏览器打开

数据来自各游戏最近一次抓取的缓存快照（cache），不发起网络请求。
新增游戏：只要 config.json 里注册了并在 data/cache/ 下有对应缓存，
页面会自动带上；前端按游戏配色有兜底样式。
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
import webbrowser
from pathlib import Path

SKILL_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("CALENDAR_DATA_DIR", SKILL_DIR / "data"))
CACHE_DIR = DATA_DIR / "cache"
CONFIG_FILE = SKILL_DIR / "config.json"
TEMPLATE_FILE = SKILL_DIR / "web" / "template.html"
OUTPUT_FILE = SKILL_DIR / "web" / "originium-calendar.html"
CSS_FILE = SKILL_DIR / "web" / "styles" / "app.css"
JS_FILE = SKILL_DIR / "web" / "scripts" / "app.js"

PLACEHOLDER = "__CAL_PAYLOAD__"

# 分类英文键 → 中文短标签（未知键回退为「活动」）
# 说明：「限时」「待定（结束时间未知的长期内容）」都并入「活动」；
#       标题含「签到」的从活动里独立成「签到」一类
CATEGORY_LABELS = {
    "activity": "活动",
    "gacha": "寻访",
    "operator": "寻访",
    "limited": "活动",
    "arsenal": "申领",
    "checkin": "签到",
    "update": "更新",
    "season": "赛季",
    "permanent": "活动",
}

# 分类展示顺序（前端筛选胶囊按此排序，未列出的排最后）
CATEGORY_ORDER = ["签到", "寻访", "申领", "赛季", "活动", "更新"]

# 标题命中即归为「签到」：上游数据只有 limited/permanent，没有签到这个分类键
CHECKIN_RE = re.compile(r"签到")

# 「赛季」按活动名统一识别；包含关键字的常驻、限时与点状记录都归入赛季。
SEASON_TITLE_KEYWORDS = ("#", "影拓丰碑", "危机合约", "战争回响", "卫戍协议")

# 游戏简称（筛选按钮用）
SHORT_NAMES = {
    "arknights": "明日方舟",
    "endfield": "终末地",
}

# 数据源 id → 页面展示名（与 config.json 的 providers 键一致）
PROVIDER_LABELS = {
    "biligame-calendar": "biligame 活动日历",
    "hypergryph-announce": "鹰角官方公告",
    "ef-cal": "ef-cal 版本日历",
    "akedata": "AKEData",
}

# 页脚「数据来源」的可点击地址。优先指向人类可读的页面，没有时指向公开 API 端点。
PROVIDER_URLS = {
    "biligame-calendar": "https://wiki.biligame.com/arknights/首页活动板块",
    "hypergryph-announce": "https://ak-webview.hypergryph.com/api/game/bulletinList?target=IOS",
    "ef-cal": "https://ef-cal.mogujun.icu/",
    "akedata": "https://www.akedata.wiki/?plugin=v3_activity",
}

# 网址由 url 字段单独承载，详情页不再展示链接。这里把备注里的网址连同紧邻的
# 「来源标签」一起剔除，否则删掉网址后会留下「公告：」「卡池横幅来源：」这类断尾。
# 不能用 \S+ 一路吞到下一个空格——那会把网址后「；活动于……」的中文描述一起吞掉。
URL_RE = re.compile(r"https?://[^\s；;，,。]+")
NOTE_SOURCE_LABEL = (
    r"(?:官方签到公告|官方活动说明|官方更新说明|官方公告|官方说明|"
    r"卡池横幅来源|活动说明|公告|来源|说明|链接)"
)


def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def clean_note(raw: str) -> str:
    """保留完整描述文字，剔除网址以及删掉网址后残留的孤立来源标签。

    多行简介（明日方舟词条页「活动简介」）保留换行分段，仅在行内合并空白。
    """
    text = str(raw or "").replace("\r\n", "\n").replace("\r", "\n")
    # 「标签：网址」整段剔除，避免只剩「公告：」「卡池横幅来源：」这类断尾。
    text = re.sub(rf"{NOTE_SOURCE_LABEL}\s*[：:]\s*{URL_RE.pattern}", "", text)
    # 其余裸网址剔除；URL_RE 遇空格/中文标点即止，不会吞掉网址后紧跟的描述。
    text = URL_RE.sub("", text)
    lines = []
    for raw_line in text.split("\n"):
        line = re.sub(r"[ \t\u00a0\u3000]+", " ", raw_line).strip()
        # 网址已删但标签仍残留时，去掉孤立标签及其前导分隔符。
        line = re.sub(rf"^[；;，,、]?\s*{NOTE_SOURCE_LABEL}\s*[：:]\s*$", "", line)
        line = line.strip(" ；;、,，")
        if line and (not lines or lines[-1] != line):
            lines.append(line)
    return "\n".join(lines)


def clean_url(raw: str) -> str:
    url = str(raw or "").strip()
    return url if url.startswith(("http://", "https://")) else ""


def build_payload() -> dict:
    cfg = load_json(CONFIG_FILE) if CONFIG_FILE.exists() else {}
    games_cfg = cfg.get("games") or {}

    games, events = [], []
    sources, fetched_times = [], []

    for gid, gcfg in games_cfg.items():
        if not gcfg.get("enabled", True):
            continue
        cache_file = CACHE_DIR / f"{gid}.json"
        if not cache_file.exists():
            print(f"[warn] 缺少缓存 {cache_file}，跳过 {gid}", file=sys.stderr)
            continue
        snap = load_json(cache_file)
        name = gcfg.get("displayName") or gid
        games.append({"id": gid, "name": name, "short": SHORT_NAMES.get(gid, name)})
        if not isinstance(snap, dict):
            print(f"[warn] 缓存格式错误，跳过 {gid}", file=sys.stderr)
            games.pop()
            continue
        if snap.get("fetchedAt"):
            fetched_times.append(str(snap["fetchedAt"]))

        # 页面页脚只写本轮缓存里真正出数的数据源
        used = []
        snapshot_events = snap.get("events") or []
        if not isinstance(snapshot_events, list):
            print(f"[warn] 缓存事件不是列表，跳过 {gid}", file=sys.stderr)
            games.pop()
            continue
        for ev in snapshot_events:
            if not isinstance(ev, dict):
                continue
            pid = str(ev.get("provider") or "").strip()
            if pid and pid not in used:
                used.append(pid)
        if used:
            sources.append({
                "gameName": name,
                "labels": [PROVIDER_LABELS.get(pid, pid) for pid in used],
                "links": [
                    {"label": PROVIDER_LABELS.get(pid, pid), "url": PROVIDER_URLS.get(pid, "")}
                    for pid in used
                ],
            })

        for ev in snapshot_events:
            if not isinstance(ev, dict):
                continue
            cat = str(ev.get("category") or "")
            end = str(ev.get("end") or "").strip()
            label = CATEGORY_LABELS.get(cat, "活动")
            season_hit = cat != "update" and any(word in str(ev.get("title") or "")
                                                 for word in SEASON_TITLE_KEYWORDS)
            source_label = ""
            # 标题含「签到」的从「活动」里独立出来（优先于其它归类）
            if CHECKIN_RE.search(str(ev.get("title") or "")) and label != "更新":
                label = "签到"
            # 赛季按活动名统一识别：五类活动归赛季，挑战/趣味活动直接排除。
            # 输入缓存可能来自未更新解析器，因此这里也覆盖旧的 permanent 赛季。
            if season_hit:
                label = "赛季"
            elif cat == "permanent" and end:
                label = "活动"
            if not end:
                source_label = label
                if not season_hit:
                    label = "活动"
            events.append({
                "id": f"{gid}:{ev.get('eventId') or ev.get('title')}",
                "game": gid,
                "gameName": name,
                "title": str(ev.get("title") or "").strip(),
                "category": cat,
                "catLabel": label,
                "sourceCatLabel": source_label,
                "start": str(ev.get("start") or "").strip(),
                "end": end,
                "permanent": bool(ev.get("permanent")),
                "note": clean_note(ev.get("note")),
                "parent": str(ev.get("parent") or "").strip(),
                "url": clean_url(ev.get("url")),
            })

    fetched_iso = max(fetched_times) if fetched_times else ""
    updated_at = "未知"
    if fetched_iso:
        try:
            fetched = dt.datetime.fromisoformat(fetched_iso)
            if fetched.tzinfo is None:
                fetched = fetched.replace(tzinfo=dt.timezone.utc)
            updated_at = fetched.astimezone(dt.timezone(dt.timedelta(hours=int(cfg.get("timezone_offset_hours", 8))))).strftime("%Y-%m-%d %H:%M")
        except ValueError:
            updated_at = fetched_iso[:16].replace("T", " ")

    timezone_offset = int(cfg.get("timezone_offset_hours", 8))
    if not -12 <= timezone_offset <= 14:
        raise ValueError("timezone_offset_hours 必须介于 -12 与 +14")
    return {
        "timezoneOffsetHours": timezone_offset,
        "generatedAt": dt.datetime.now(dt.timezone(dt.timedelta(hours=timezone_offset))).strftime("%Y-%m-%d %H:%M"),
        "updatedAt": updated_at,
        "fetchedAtIso": fetched_iso,
        "games": games,
        "sources": sources,
        "categoryOrder": CATEGORY_ORDER,
        "events": events,
    }


def read_parts(folder: Path, suffix: str) -> str:
    """按文件名顺序读取扩展片段（样式/脚本各自目录），追加到主文件之后。"""
    if not folder.is_dir():
        return ""
    return "".join("\n" + p.read_text(encoding="utf-8") for p in sorted(folder.glob("*" + suffix)) if p.is_file())


def render(payload: dict) -> str:
    template = TEMPLATE_FILE.read_text(encoding="utf-8")
    js = json.dumps(payload, ensure_ascii=False).replace("</", "<\\/")
    css = CSS_FILE.read_text(encoding="utf-8") + read_parts(CSS_FILE.parent / "parts", ".css")
    app_js = JS_FILE.read_text(encoding="utf-8") + read_parts(JS_FILE.parent / "parts", ".js")
    if template.count("<!-- CAL_STYLES -->") != 1 or template.count("<!-- CAL_SCRIPT -->") != 1:
        raise RuntimeError("模板必须恰好包含一个 CSS 与 JavaScript 插入点")
    html = (template.replace("<!-- CAL_STYLES -->", "<style>\n" + css + "\n</style>", 1)
            .replace("<!-- CAL_SCRIPT -->", "<script>\n" + app_js + "\n</script>", 1))
    if html.count(PLACEHOLDER) != 1:
        raise RuntimeError(f"页面 JavaScript 必须恰好包含一个数据占位符 {PLACEHOLDER}")
    return html.replace(PLACEHOLDER, js, 1)


def main() -> int:
    parser = argparse.ArgumentParser(description="生成活动时间轴页面")
    parser.add_argument("--open", action="store_true", help="生成后用默认浏览器打开")
    args = parser.parse_args()

    if not TEMPLATE_FILE.exists():
        print(f"模板不存在：{TEMPLATE_FILE}", file=sys.stderr)
        return 2

    payload = build_payload()
    html = render(payload)
    OUTPUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp_file = OUTPUT_FILE.with_suffix(".html.tmp")
    try:
        tmp_file.write_text(html, encoding="utf-8", newline="\n")
        tmp_file.replace(OUTPUT_FILE)
    finally:
        tmp_file.unlink(missing_ok=True)

    timed = sum(1 for e in payload["events"] if e["end"])
    perm = len(payload["events"]) - timed
    print(f"已生成 {OUTPUT_FILE}")
    print(f"  {len(payload['events'])} 项活动（定时 {timed} / 长期 {perm}）· 数据更新于 {payload['updatedAt']}")

    if args.open:
        webbrowser.open(OUTPUT_FILE.as_uri())
    return 0


if __name__ == "__main__":
    sys.exit(main())
