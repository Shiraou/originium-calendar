#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""《明日方舟》· 鹰角官方公告（备份源）

    列表  https://ak-webview.hypergryph.com/api/game/bulletinList?target=IOS
    详情  https://ak-webview.hypergryph.com/api/game/bulletin/{cid}   ← 路径式，?cid= 会 404

为什么它能当备份：

* 唯一能**提前预告**的源。实测提前量 5~13 天（昨日海 10/03 公告 → 10/09 开始），
  正好支撑「开始前 1 天」观测点，而 biligame 的日历只有未来 2~3 周且可能为空。
* 正文天然分段，活动结束与兑换结束分开写：

      一、全新SideStory「昨日海」，活动关卡开启
      活动时间：10月09日 12:00 - 10月30日 03:59
      活动关卡将进行分段式开启：
      ◆「雷亚-伊比利亚」开启时间：10月09日 12:00 - 10月23日 03:59
      ◆「“我们的伊比利亚”」开启时间：10月16日 16:00 - 10月23日 03:59

硬限制（详见 references/arknights.md）：

* `displayType=2` 是跳转卡片，`content` 为空 → 拿不到时间；只有大活动公告有全文。
* `bulletinList` 固定 17 条、无分页，只覆盖最近约 1 个月。
"""

from __future__ import annotations

import datetime as dt
import hashlib
import re

from .base import CalendarProvider, ProviderResult, build_event, http_get, to_game_tz

DEFAULT_LIST_URL = "https://ak-webview.hypergryph.com/api/game/bulletinList?target=IOS"
DEFAULT_DETAIL_URL = "https://ak-webview.hypergryph.com/api/game/bulletin/{cid}"

_CN_NUM = "一二三四五六七八九十"
_SEC_HEAD = re.compile(rf"^([{_CN_NUM}]{{1,3}})、(.+)$")
_TIME_LINE = re.compile(r"^(活动时间|开放时间|更新时间|售卖时间|上架时间)[:：]\s*(.+)$")
_SUB_SEG = re.compile(r"^◆\s*[「『【](.+?)[」』】]\s*(?:开启时间|开放时间)[:：]\s*(.+)$")
_BRACKET = re.compile(r"^[【\[](.+?)[】\]]\s*$")

_POINT = re.compile(
    r"^(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日"
    r"(?:\s*(\d{1,2})\s*[:：]\s*(\d{2}))?\s*$"
)
_RANGE_SEP = re.compile(r"\s*(?:-|~|～|至|到)\s*")


class ArknightsHypergryphProvider(CalendarProvider):
    game_id = "arknights"
    provider_id = "hypergryph-announce"
    display_name = "鹰角官方公告（明日方舟）"

    def fetch(self, cfg, pcfg, game_cfg, sync=None) -> ProviderResult:
        # 公告列表固定只有最近 17 条，天然是增量窗口，无需按 sync 跳过历史
        self._offset = int(cfg.get("timezone_offset_hours", 8))
        list_url = pcfg.get("list_url") or DEFAULT_LIST_URL
        detail_tpl = pcfg.get("detail_url") or DEFAULT_DETAIL_URL
        timeout = pcfg.get("timeout", 30)
        cats = set(pcfg.get("categories") or [1])
        limit = int(pcfg.get("max_details", 12))

        payload = http_get(list_url, cfg, timeout=timeout)
        items = ((payload.get("data") or {}).get("list") or [])
        picked = [x for x in items if x.get("category") in cats][:limit]

        stats = {"bulletins": len(items), "picked": len(picked),
                 "empty": 0, "failed": 0, "ok": 0, "segments": 0}
        events, errors = [], []
        for item in picked:
            cid = item.get("cid")
            try:
                detail = http_get(detail_tpl.format(cid=cid), cfg, timeout=timeout)
            except Exception as exc:  # noqa: BLE001
                stats["failed"] += 1
                errors.append(f"{cid}: {exc}")
                continue
            data = detail.get("data") or {}
            if data.get("displayType") != 1 or not data.get("content"):
                stats["empty"] += 1      # 跳转卡片，没有正文
                continue
            events += self._events_from_bulletin(data)
            stats["ok"] += 1

        if not events:
            raise RuntimeError(
                f"官方公告解析到 0 条活动（{len(picked)} 篇中 "
                f"{stats['empty']} 篇为空正文）" + (f"；{'; '.join(errors[:2])}" if errors else ""))
        stats["segments"] = max(0, len(events) - stats["ok"])
        return ProviderResult(events, version=self._version(events), degraded="",
                              stats=stats)

    # ------------------------------------------------------------------ 解析

    def _events_from_bulletin(self, data: dict) -> list[dict]:
        pub = self._pub_date(data.get("displayTime"))
        if not pub:
            return []
        cid = data.get("cid", "")
        lines = self._to_lines(data.get("content", ""))
        found: list[tuple[dict, bool]] = []

        section, pending = None, None
        for i, line in enumerate(lines):
            m = _SEC_HEAD.match(line)
            if m:
                section = {"idx": m.group(1), "title": m.group(2).strip(), "time": None}
                pending = None
                continue

            m = _SUB_SEG.match(line)
            if m:
                rng = self._parse_range(m.group(2), pub)
                if rng:
                    found.append((self._build(
                        cid, f"seg-{i}", m.group(1), rng, "activity",
                        f"{section['title']} 的分段" if section else ""), True))
                continue

            m = _TIME_LINE.match(line)
            if m:
                rng = self._parse_range(m.group(2), pub)
                if not rng:
                    continue
                target = pending or section
                if target is None or target.get("time"):
                    continue
                target["time"] = rng
                # 只有区间才是「活动」；单点（更新时间）是版本维护，不做提醒
                if rng[1]:
                    found.append((self._build(
                        cid, f"sec-{i}", target["title"], rng,
                        "gacha" if "寻访" in target["title"] else "activity", ""), False))
                pending = None
                continue

            m = _BRACKET.match(line)
            if m:
                nxt = lines[i + 1] if i + 1 < len(lines) else ""
                if _TIME_LINE.match(nxt):
                    pending = {"title": m.group(1).strip(), "time": None}
                continue

        return self._merge_windows(found)

    @staticmethod
    def _merge_windows(found: list[tuple[dict, bool]]) -> list[dict]:
        """同一篇公告里起止完全相同的多个条目合并成一条。

        活动公告经常出现「一、活动关卡 / 二、限时寻访 / 四、新装上架」三段
        时间完全一样，逐条展开会在同一天刷出三四条重复提醒。合并后按窗口提醒一次，
        标题取最具体的分段名（◆），其余写入 note。
        """
        groups: dict[tuple, list[tuple[dict, bool]]] = {}
        order: list[tuple] = []
        for ev, is_sub in found:
            key = (ev["start"], ev["end"])
            if key not in groups:
                groups[key] = []
                order.append(key)
            groups[key].append((ev, is_sub))

        out = []
        for key in sorted(order):
            members = groups[key]
            head = next((e for e, sub in members if sub), members[0][0])
            if len(members) > 1:
                others = [e["title"] for e, _ in members if e is not head]
                head = {**head,
                        "note": "同窗口：" + "／".join(t[:18] for t in others[:4])}
            out.append(head)
        return out

    def _build(self, cid, key, title, rng, category, note) -> dict:
        start, end = rng
        slug = hashlib.md5(str(key).encode("utf-8")).hexdigest()[:8]
        return build_event(
            game_id=self.game_id, provider_id=self.provider_id,
            event_id=f"{cid}-{slug}", title=title,
            start=to_game_tz(start, self._offset),
            end=to_game_tz(end, self._offset) if end else None,
            category=category, note=note,
            url=f"https://ak-webview.hypergryph.com/api/game/bulletin/{cid}",
        )

    # ------------------------------------------------------------ 时间解析

    @staticmethod
    def _to_lines(html: str) -> list[str]:
        txt = re.sub(r"<br\s*/?>", "\n", html)
        txt = re.sub(r"</(?:p|div|h\d|li|tr)>", "\n", txt)
        txt = re.sub(r"<[^>]+>", "", txt)
        txt = (txt.replace("&nbsp;", " ").replace("&amp;", "&")
                  .replace("&lt;", "<").replace("&gt;", ">"))
        return [l.strip() for l in txt.split("\n") if l.strip()]

    @staticmethod
    def _pub_date(value: str) -> dt.datetime | None:
        try:
            d = dt.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        except ValueError:
            return None
        if d.tzinfo is None:
            d = d.replace(tzinfo=dt.timezone(dt.timedelta(hours=8)))
        return d

    @classmethod
    def _parse_range(cls, text: str, pub: dt.datetime) -> tuple | None:
        text = re.split(r"[。；;，,]", text.strip())[0]
        parts = _RANGE_SEP.split(text)
        if len(parts) == 2:
            a = cls._one_point(parts[0], pub.year, is_end=False)
            b = cls._one_point(parts[1], pub.year, is_end=True)
            if not a or not b:
                return None
            # 12 月发的 1 月活动：起始月明显早于发布月 → 其实是次年
            if a.month < pub.month - 6:
                a = a.replace(year=a.year + 1)
            if b < a:
                try:
                    b = b.replace(year=b.year + 1)
                except ValueError:
                    return None
            return a, b
        a = cls._one_point(text, pub.year, is_end=False)
        return (a, None) if a else None

    @staticmethod
    def _one_point(text: str, year: int, is_end: bool = False) -> dt.datetime | None:
        """解析单个日期/时间点。只有日期没有时分时：开始取 06:00，结束取 04:00。"""
        m = _POINT.match(text.strip())
        if not m:
            return None
        y = int(m.group(1)) if m.group(1) else year
        if m.group(4) is not None:
            hh, mi = int(m.group(4)), int(m.group(5))
        else:
            hh, mi = (4, 0) if is_end else (6, 0)
        try:
            return dt.datetime(y, int(m.group(2)), int(m.group(3)), hh, mi)
        except ValueError:
            return None

    @staticmethod
    def _version(events: list[dict]) -> str:
        ends = [e["endDate"] for e in events if e.get("endDate")]
        return f"至 {max(ends)}" if ends else "-"
