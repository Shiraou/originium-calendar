#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""《明日方舟》· biligame wiki（EventCalendar + 词条页分段）

两级数据：

1. **EventCalendar**（全量骨架，446 条）
   https://wiki.biligame.com/arknights/index.php?title=MediaWiki:EventCalendar.js&action=raw
   首页那个 `wikitable eventCalendar noselect` 空表格就是由这段 JS 填充的。
   文件里顶层只有 events 一个数据对象：

       events={
           443: ["SideStory「昨日海」",2026,10,9,2026,10,30,2026,10,23],
           445: ["恒远津梁限时活动",2026,10,16,2026,10,30],
       }

   格式：[名称, 开始年,月,日, 结束年,月,日, (可选)子阶段年,月,日]
   只有日期粒度、没有时分；第三个日期通常是**兑换/商店结束日**，不是关卡结束日。

2. **词条页分段**（只对「已经开始且尚未结束」的活动抓）
   日历接口拿不到活动内部的分段（例如「昨日海」分 雷亚-伊比利亚 / “我们的伊比利亚”
   两段开图，商店又晚一周才关）。词条页里有两类结构化信息：

       {{ActInfo|2026|10|09|2026|10|23|2026|10|30|活动名称=…|n=true}}
                开始        关卡结束     兑换结束

       ◆「雷亚-伊比利亚」开启时间：10月09日 12:00 - 10月23日 03:59

   抓取条件见 references/arknights.md。
"""

from __future__ import annotations

import datetime as dt
import hashlib
import re

from .base import CalendarProvider, ProviderResult, build_event, http_get, to_game_tz

# 两个取法等价，按顺序尝试：raw 直取 → api.php 取修订内容
DEFAULT_ENDPOINTS = [
    "https://wiki.biligame.com/arknights/index.php"
    "?title=MediaWiki:EventCalendar.js&action=raw",
    "https://wiki.biligame.com/arknights/api.php"
    "?action=query&prop=revisions&titles=MediaWiki:EventCalendar.js"
    "&rvprop=content&rvslots=main&format=json",
]
DEFAULT_PAGE_API = "https://wiki.biligame.com/arknights/api.php"

# 标题里的装饰前缀 / 后缀，用于猜词条页名
_DECOR_PREFIX = re.compile(r"^(?:SideStory|故事集|限时活动|联动|复刻|合作)")
_DECOR_SUFFIX = re.compile(r"(?:限时登录|限时活动|活动)$")
_BRACKET = re.compile(r"[「『]([^」』]+)[」』]")

# wiki 正文里的时间区间：10月09日 12:00 - 10月23日 03:59
_POINT = re.compile(
    r"^(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日"
    r"(?:\s*(\d{1,2})\s*[:：]\s*(\d{2}))?\s*$"
)
_RANGE_SEP = re.compile(r"\s*(?:-|~|～|至|到)\s*")


class ArknightsBiligameProvider(CalendarProvider):
    game_id = "arknights"
    provider_id = "biligame-calendar"
    display_name = "biligame wiki 活动日历（明日方舟）"

    # ------------------------------------------------------------------ 主流程

    def fetch(self, cfg, pcfg, game_cfg, sync=None) -> ProviderResult:
        self._offset = int(cfg.get("timezone_offset_hours", 8))
        raw = self._download(cfg, pcfg)

        records = self._parse_ec(raw)
        if not records:
            raise RuntimeError("EventCalendar 解析到 0 条活动")

        sync = sync or {}
        cutoff = str(sync.get("cutoff") or "")
        archived_idx = set()
        for eid in (sync.get("archived_ids") or ()):
            m = re.match(r"^biligame-calendar:ec(\d+)(?:-|$)", str(eid))
            if m:
                archived_idx.add(m.group(1))

        stats = {"total": len(records), "ok": 0, "missing_time": 0,
                 "bad_time": 0, "permanent": 0, "skippedHistory": 0,
                 "enrichCandidates": 0, "enriched": 0, "pageMissed": 0,
                 "enrichFromCache": 0, "segments": 0, "actinfo": 0}
        # events_by_idx: 每个 EC 条目对应的事件列表（增强后可能一变多）
        events_by_idx: dict[str, list[dict]] = {}
        order: list[str] = []

        for rec in records:
            # 增量：已归档、且结束日早于 cutoff 的历史条目不构建、不精修
            if archived_idx and cutoff and rec["idx"] in archived_idx:
                end = self._date(rec["values"][4:7])
                if end and end.isoformat() < cutoff:
                    stats["skippedHistory"] += 1
                    continue
            base = self._base_event(rec, stats)
            if base is None:
                continue
            events_by_idx[rec["idx"]] = [base]
            order.append(rec["idx"])
            stats["ok"] += 1
            if base["permanent"]:
                stats["permanent"] += 1

        if pcfg.get("enrich", True):
            self._enrich(cfg, pcfg, records, events_by_idx, stats)

        events = [e for idx in order for e in events_by_idx[idx]]
        return ProviderResult(events, version=self._version(events), degraded="",
                              stats=stats,
                              allow_empty=stats["skippedHistory"] > 0)

    # ------------------------------------------------------------- EventCalendar

    @staticmethod
    def _parse_ec(raw: str) -> list[dict]:
        block = re.search(r"events\s*=\s*\{(.*?)\n\}", raw, re.S)
        if not block:
            raise RuntimeError("EventCalendar.js 里找不到 events 数据块（页面可能已改版）")
        out = []
        for idx, inner in re.findall(r"(\d+)\s*:\s*\[(.*?)\]", block.group(1), re.S):
            values = ArknightsBiligameProvider._values(inner)
            out.append({"idx": idx, "values": values})
        return out

    def _base_event(self, rec: dict, stats: dict) -> dict | None:
        values = rec["values"]
        if not values or not isinstance(values[0], str):
            stats["bad_time"] += 1
            return None
        title = values[0].strip()
        start = self._date(values[1:4])
        end = self._date(values[4:7])
        sub = self._date(values[7:10])
        if not start:
            stats["missing_time"] += 1
            return None
        if end and end < start:
            # wiki 里的笔误（如结束年份写成 23、或结束早于开始）。
            # 这种条目实际早已结束，直接丢弃，不能当成常驻保留下来。
            stats["bad_time"] += 1
            return None

        # 只有日期粒度：开始取 00:00，结束取当日 23:59:59，让「当天」完整落在区间内
        start_dt = dt.datetime(start.year, start.month, start.day, 0, 0, 0)
        end_dt = dt.datetime(end.year, end.month, end.day, 23, 59, 59) if end else None
        note = f"子阶段/寻访结束：{sub.isoformat()}" if sub else ""
        rec["start"], rec["end"], rec["sub"] = start_dt, end_dt, sub
        return build_event(
            game_id=self.game_id, provider_id=self.provider_id,
            event_id=f"ec{rec['idx']}", title=title,
            start=to_game_tz(start_dt, self._offset),
            end=to_game_tz(end_dt, self._offset) if end_dt else None,
            category=self._category(title),
            permanent=end_dt is None, status="", note=note,
            url="https://wiki.biligame.com/arknights/%E9%A6%96%E9%A1%B5%E6%B4%BB%E5%8A%A8%E6%9D%BF%E5%9D%97",
        )

    def _download(self, cfg, pcfg) -> str:
        """按顺序尝试各取法，返回 JS 原文。全部失败抛异常（由主程序切备份源/缓存）。"""
        endpoints = pcfg.get("endpoints") or ([pcfg["endpoint"]] if pcfg.get("endpoint") else []) \
            or DEFAULT_ENDPOINTS
        errors = []
        for url in endpoints:
            try:
                if "api.php" in url:
                    payload = http_get(url, cfg, timeout=pcfg.get("timeout", 40))
                    pages = (payload.get("query") or {}).get("pages") or {}
                    for page in pages.values():
                        revs = page.get("revisions") or []
                        if revs:
                            slots = revs[0].get("slots") or {}
                            return (slots.get("main") or {}).get("*", "")
                    raise RuntimeError("api.php 未返回页面内容")
                return http_get(url, cfg, timeout=pcfg.get("timeout", 40), expect_json=False)
            except Exception as exc:  # noqa: BLE001
                errors.append(f"{url} -> {exc}")
        raise RuntimeError("所有取法均失败：" + " | ".join(errors))

    # ----------------------------------------------------------------- 词条页增强

    def _enrich(self, cfg, pcfg, records, events_by_idx, stats) -> None:
        """给 EventCalendar 的粗粒度条目补上词条页的 ActInfo 与分段。

        替换而不是追加：EventCalendar 的「结束日」其实是兑换截止日，
        直接用来发「结束前 N 天」会把已经关掉的关卡当成还在开。

        分两步，顺序不能反：
        ① 本地解析缓存命中就套用，**不看活动是否还在进行**。
           一旦漏了这一步，活动结束的次日就抓不到精修值，end 会从「关卡结束」
           回退成 EventCalendar 的「兑换截止」——已过期的触发点被重新拖回
           补发窗口，凭空多一条「补发」，同日还会被判成一次改期。
        ② 只有进行中、或刚结束 grace 天内的活动才发请求刷新缓存。
        """
        tz = dt.timezone(dt.timedelta(hours=self._offset))
        now = dt.datetime.now(tz)
        cats = set(pcfg.get("enrich_categories") or ["activity"])
        tolerance = dt.timedelta(days=int(pcfg.get("actinfo_tolerance_days", 5)))
        limit = int(pcfg.get("max_enrich", 8))
        # 结束后仍允许抓取的宽限天数，需覆盖补发窗口（late_window_days）
        grace = dt.timedelta(days=int(pcfg.get("enrich_after_end_days", 3)))
        cache: dict[str, tuple] = {}
        store = self._load_store(pcfg)

        eligible = []
        for rec in records:
            evs = events_by_idx.get(rec["idx"])
            if not evs:
                continue
            base = evs[0]
            if base["permanent"] or base["category"] not in cats:
                continue
            if not rec.get("start") or not rec.get("end"):
                continue
            eligible.append(rec)

        # ① 缓存先行：与活动是否进行中无关，键是「标题 + 开始日」，不会串期
        applied: set[str] = set()
        traced: dict[str, bool] = {}      # idx -> 是否拿到 ActInfo，末尾统一统计
        for rec in eligible:
            base = events_by_idx[rec["idx"]][0]
            ckey = f"{base['title']}|{rec['start'].date().isoformat()}"
            cached = store["items"].get(ckey)
            if not cached:
                continue
            traced[rec["idx"]] = self._apply(
                rec, base, cached.get("page", ""),
                self._load_actinfo(cached.get("actinfo")),
                self._load_segments(cached.get("segments")),
                events_by_idx)
            applied.add(rec["idx"])
            stats["enrichFromCache"] += 1

        # ② 抓取刷新：只在进行中、或结束后 grace 天内的活动上花请求
        targets = [rec for rec in eligible
                   if to_game_tz(rec["start"], self._offset) <= now
                   <= to_game_tz(rec["end"], self._offset) + grace]
        stats["enrichCandidates"] = len(targets)

        for rec in targets[:limit]:
            base = events_by_idx[rec["idx"]][0]
            ckey = f"{base['title']}|{rec['start'].date().isoformat()}"
            known_page = (store["items"].get(ckey) or {}).get("page", "")
            page, wikitext, actinfo = self._resolve_page(
                cfg, pcfg, base["title"], rec["start"].date(),
                tolerance, cache, stats, prefer=known_page)

            if not wikitext:
                # 抓取失败（限流/超时）：缓存已在第①步用过，这里不再退化成粗粒度日期
                if rec["idx"] not in applied:
                    stats["pageMissed"] += 1
                continue

            segments = self._extract_segments(
                wikitext, (actinfo or {}).get("start", rec["start"]).year)
            store["items"][ckey] = {
                "page": page,
                "actinfo": self._dump_actinfo(actinfo),
                "segments": self._dump_segments(segments),
                "savedAt": now.isoformat(),
            }
            store["dirty"] = True
            traced[rec["idx"]] = self._apply(
                rec, base, page, actinfo, segments, events_by_idx)

        # 同一活动可能先套缓存、再被新抓取覆盖，统计按最终形态算一次
        stats["enriched"] = len(traced)
        stats["segments"] = sum(max(0, len(events_by_idx[i]) - 1) for i in traced)
        stats["actinfo"] = sum(1 for has in traced.values() if has)

        if store["dirty"]:
            self._save_store(store, pcfg)

    def _apply(self, rec, base, page, actinfo, segments, events_by_idx) -> bool:
        """用一份词条页解析结果重建该 EC 条目的事件（替换，不追加）。

        返回是否带回了 ActInfo，供调用方统计。
        """
        main_start, main_end, act_name = self._main_window(rec, actinfo)
        short = self._short_name(act_name or base["title"])

        # 与主活动窗口完全重合的分段不单独发，但把名字记进主活动备注
        same = [n for n, s, e, _ in segments if (s, e) == (main_start, main_end)]
        note = self._main_note(actinfo, page)
        if same:
            note += "；首段：" + "／".join(same)

        rebuilt = [self._event(
            rec, base, key="main", title=base["title"],
            start=main_start, end=main_end, category=base["category"], note=note)]

        # 兑换期：EventCalendar 的 end 才是兑换截止，通常晚于关卡结束
        if actinfo and actinfo.get("exchange_end") and main_end:
            if actinfo["exchange_end"] > main_end:
                rebuilt.append(self._event(
                    rec, base, key="shop", title=f"{short}·兑换截止",
                    start=main_start, end=actinfo["exchange_end"],
                    category="activity", observe=["end"],
                    note=f"兑换商店关闭（活动关卡已于 "
                         f"{main_end:%m-%d %H:%M} 结束）"))

        # ◆ 分段 / 【商店】分段
        seen = {(main_start, main_end)}
        for name, s, e, kind in segments:
            if (s, e) in seen:
                continue
            seen.add((s, e))
            rebuilt.append(self._event(
                rec, base, key=f"{kind}:{name}", title=f"{short}·{name}",
                start=s, end=e, category=base["category"],
                parent=base["title"],
                note=f"{act_name or base['title']} 的分段"))

        events_by_idx[rec["idx"]] = rebuilt
        return bool(actinfo)

    # ------------------------------------------------------- 解析结果持久缓存

    def _store_path(self):
        import os
        from pathlib import Path
        data_dir = Path(os.environ.get("CALENDAR_DATA_DIR", Path(__file__).resolve().parent.parent / "data"))
        return data_dir / "cache" / "arknights_enrich.json"

    def _load_store(self, pcfg) -> dict:
        """词条页解析结果的本地缓存。

        作用有二：① 减少对 wiki 的重复请求；② wiki 偶发限流/超时时沿用上次结果，
        避免同一条活动的 end 在「ActInfo 关卡结束」和「EventCalendar 兑换截止」之间
        来回跳 —— 那会被框架判定成「改期」而每天重发一次。
        """
        import json
        from pathlib import Path
        try:
            raw = json.loads(Path(self._store_path()).read_text(encoding="utf-8"))
            items = raw.get("items") or {}
        except Exception:  # noqa: BLE001
            items = {}
        keep_days = int(pcfg.get("enrich_cache_days", 45))
        cutoff = (dt.datetime.now() - dt.timedelta(days=keep_days)).isoformat()
        items = {k: v for k, v in items.items()
                 if (v.get("savedAt") or "") >= cutoff}
        return {"items": items, "dirty": False}

    def _save_store(self, store: dict, pcfg) -> None:
        if pcfg.get("_read_only_cache"):
            return
        import json
        from pathlib import Path
        path = Path(self._store_path())
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps({"version": 1, "items": store["items"]},
                                       ensure_ascii=False, indent=1), encoding="utf-8")
        except Exception:  # noqa: BLE001
            pass

    @staticmethod
    def _dump_actinfo(actinfo) -> dict:
        if not actinfo:
            return {}
        return {k: (v.isoformat() if isinstance(v, dt.datetime) else v)
                for k, v in actinfo.items()}

    @staticmethod
    def _load_actinfo(raw) -> dict | None:
        if not raw:
            return None
        out = {}
        for k, v in raw.items():
            if k == "name":
                out[k] = v
            elif v:
                try:
                    out[k] = dt.datetime.fromisoformat(v)
                except (TypeError, ValueError):
                    out[k] = None
            else:
                out[k] = None
        return out

    @staticmethod
    def _dump_segments(segments) -> list:
        return [[n, s.isoformat(), e.isoformat(), k] for n, s, e, k in segments]

    @staticmethod
    def _load_segments(raw) -> list:
        out = []
        for item in raw or []:
            try:
                n, s, e, k = item
                out.append((n, dt.datetime.fromisoformat(s),
                            dt.datetime.fromisoformat(e), k))
            except (TypeError, ValueError):
                continue
        return out

    def _event(self, rec, base, *, key, title, start, end, category,
               note="", observe=None, parent="") -> dict:
        slug = key if key.startswith(("main", "shop")) else \
            hashlib.md5(key.encode("utf-8")).hexdigest()[:8]
        return build_event(
            game_id=self.game_id, provider_id=self.provider_id,
            event_id=f"ec{rec['idx']}-{slug}", title=title,
            start=to_game_tz(start, self._offset),
            end=to_game_tz(end, self._offset) if end else None,
            category=category, note=note, observe=observe, parent=parent,
            url=base.get("url", ""),
        )

    def _main_window(self, rec, actinfo):
        """主活动窗口：优先 ActInfo（有精确时分），否则回退 EventCalendar。"""
        if actinfo and actinfo.get("start") and actinfo.get("stage_end"):
            return actinfo["start"], actinfo["stage_end"], actinfo.get("name", "")
        return rec["start"], rec["end"], ""

    @staticmethod
    def _main_note(actinfo, page) -> str:
        if not actinfo:
            return f"词条页 {page} 无 ActInfo，沿用日历日期"
        return f"词条页 {page}（ActInfo）"

    # --------------------------------------------------------------- 页面定位

    def _resolve_page(self, cfg, pcfg, title, ec_start, tolerance, cache, stats, prefer=""):
        """标题 → 词条页 wikitext + ActInfo。

        wiki 的复刻/多期活动用 `/2`、`/3` 子页面区分，且老页面的 ActInfo 不会更新，
        所以必须用「ActInfo 开始日期 ≈ EventCalendar 开始日期」来校验选对页面。

        分两轮：先把所有直觉候选的**主页面**试完，再试子页面。否则
        `SideStory「昨日海」/2`、`/3` 这种必然不存在的组合会把试错配额吃光。

        prefer：上次精修成功命中的页面名。日常刷新直接打这一个页面（1 次请求），
        命中校验失败再回退到候选扫描，避免每次更新都把 9 个候选全试一遍。
        """
        api = pcfg.get("page_api") or DEFAULT_PAGE_API
        max_tries = int(pcfg.get("max_page_tries", 9))
        cands = self._page_candidates(title)
        plan = list(cands) + [f"{c}/{n}" for c in cands for n in (2, 3)]
        if prefer:
            plan = [prefer] + [p for p in plan if p != prefer]
        tried = 0

        for page in plan:
            if tried >= max_tries:
                break
            if page in cache:
                wikitext, actinfo = cache[page]
            else:
                tried += 1
                wikitext = self._wikitext(cfg, pcfg, api, page)
                actinfo = self._parse_actinfo(wikitext) if wikitext else None
                cache[page] = (wikitext, actinfo)
            if not wikitext:
                continue
            if actinfo and actinfo.get("start"):
                if abs((actinfo["start"].date() - ec_start).days) <= tolerance.days:
                    return page, wikitext, actinfo
                continue          # 页面还在上一期，换下一个候选
            # 没 ActInfo 但确有分段，也接受
            if self._extract_segments(wikitext, ec_start.year):
                return page, wikitext, None
        return None, None, None

    def _wikitext(self, cfg, pcfg, api, page) -> str:
        import urllib.parse
        url = api + "?" + urllib.parse.urlencode({
            "action": "parse", "page": page, "prop": "wikitext", "format": "json"})
        try:
            payload = http_get(url, cfg, timeout=pcfg.get("timeout", 40))
        except Exception:  # noqa: BLE001
            return ""
        if "error" in payload:
            return ""
        return ((payload.get("parse") or {}).get("wikitext") or {}).get("*", "")

    @staticmethod
    def _page_candidates(title: str) -> list[str]:
        cands, seen = [], []

        def add(x):
            x = (x or "").strip()
            if x and x not in seen:
                seen.append(x)
                cands.append(x)

        add(title)
        stripped = _DECOR_PREFIX.sub("", title)
        add(stripped)
        for m in _BRACKET.finditer(title):
            add(m.group(1))
        add(_DECOR_SUFFIX.sub("", stripped))
        add(re.split(r"[：:]", stripped)[0])
        return cands

    # ------------------------------------------------------------------ 解析

    @staticmethod
    def _parse_actinfo(wikitext: str) -> dict | None:
        """{{ActInfo|Y|M|D|Y|M|D|Y|M|D|活动名称=…|n=…|开始时分=…}}

        p1-3 开始、p4-6 关卡结束、p7-9 兑换结束（模板里两者都按 03:59 计）。
        开始时分默认：n=0 → 04:00；n 非空 → 12:00；缺省 → 16:00。
        """
        m = re.search(r"\{\{\s*ActInfo\s*\|([^}]*)\}\}", wikitext)
        if not m:
            return None
        parts = [p.strip() for p in m.group(1).split("|")]
        positional = [p for p in parts if "=" not in p]
        named = {}
        for p in parts:
            if "=" in p:
                k, _, v = p.partition("=")
                named[k.strip()] = v.strip()
        if len(positional) < 9:
            return None

        def mk(triple, h, mi):
            try:
                return dt.datetime(int(triple[0]), int(triple[1]), int(triple[2]), h, mi)
            except (ValueError, TypeError):
                return None

        hh, mm = 16, 0
        if named.get("开始时分"):
            hm = re.match(r"(\d{1,2})\s*[:：]\s*(\d{2})", named["开始时分"])
            if hm:
                hh, mm = int(hm.group(1)), int(hm.group(2))
        elif "n" in named:
            hh = 4 if named["n"] == "0" else 12

        start = mk(positional[0:3], hh, mm)
        stage_end = mk(positional[3:6], 3, 59)
        exchange_end = mk(positional[6:9], 3, 59)
        if not start:
            return None
        return {"start": start, "stage_end": stage_end,
                "exchange_end": exchange_end,
                "name": named.get("活动名称", "")}

    @classmethod
    def _extract_segments(cls, wikitext: str, year: int) -> list[tuple]:
        """返回 [(名称, start, end, kind)]。kind: segment（◆开图）/ shop（【商店】）。"""
        flat = re.sub(r"<[^>]+>", "", wikitext).replace("◆", "\n◆")
        out, seen = [], set()

        for line in flat.split("\n"):
            m = re.match(r"◆\s*[「『](.+?)[」』]\s*(?:开启时间|开放时间)\s*[:：]\s*(.+)$",
                         line.strip())
            if not m:
                continue
            rng = cls._parse_range(m.group(2), year)
            if rng and (m.group(1), rng[0], rng[1]) not in seen:
                seen.add((m.group(1), rng[0], rng[1]))
                out.append((m.group(1), rng[0], rng[1], "segment"))

        for m in re.finditer(
                r"【([^】]{2,24})】\s*(?:开放时间|售卖时间)\s*[:：]\s*([^\n]+)", flat):
            rng = cls._parse_range(m.group(2), year)
            if rng and (m.group(1), rng[0], rng[1]) not in seen:
                seen.add((m.group(1), rng[0], rng[1]))
                out.append((m.group(1), rng[0], rng[1], "shop"))
        return out

    @classmethod
    def _parse_range(cls, text: str, year: int) -> tuple | None:
        text = re.split(r"[◆<\n；;。]", text)[0].strip()
        parts = _RANGE_SEP.split(text)
        if len(parts) < 2:
            return None
        a = cls._one_point(parts[0], year)
        b = cls._one_point(parts[-1], year)
        if not a or not b:
            return None
        if b < a:
            try:
                b = b.replace(year=b.year + 1)
            except ValueError:
                return None
        return a, b

    @staticmethod
    def _one_point(text: str, year: int) -> dt.datetime | None:
        m = _POINT.match(text.strip())
        if not m:
            return None
        y = int(m.group(1)) if m.group(1) else year
        try:
            return dt.datetime(y, int(m.group(2)), int(m.group(3)),
                               int(m.group(4) or 0), int(m.group(5) or 0))
        except ValueError:
            return None

    # ------------------------------------------------------------------ 小工具

    @staticmethod
    def _values(inner: str) -> list:
        out = []
        for text, num in re.findall(r'"((?:[^"\\]|\\.)*)"|(-?\d+)', inner):
            out.append(text if text else int(num))
        return out

    @staticmethod
    def _date(triple) -> dt.date | None:
        if len(triple) != 3 or any(not isinstance(x, int) for x in triple):
            return None
        try:
            return dt.date(triple[0], triple[1], triple[2])
        except ValueError:
            return None  # 哨兵值，如 9999,99,99

    @staticmethod
    def _category(title: str) -> str:
        if "寻访" in title:
            return "gacha"
        if "签到" in title:
            return "checkin"
        return "activity"

    @staticmethod
    def _short_name(title: str) -> str:
        """「SideStory「昨日海」」→「昨日海」；用于拼接分段标题。"""
        m = _BRACKET.search(title or "")
        if m:
            return m.group(1)
        return _DECOR_PREFIX.sub("", title or "").strip() or title or ""

    @staticmethod
    def _version(events: list[dict]) -> str:
        ends = [e["endDate"] for e in events if e.get("endDate")]
        return f"至 {max(ends)}" if ends else "-"
