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

   日期粒度的时间约定（仅日期没有精确时间时）：
   开始 = 开始当天 06:00，结束 = 结束当天 04:00。

2. **词条页分段**（只对「已经开始且尚未结束」的活动抓）
   日历接口拿不到活动内部的分段（例如「昨日海」分 雷亚-伊比利亚 / “我们的伊比利亚”
   两段开图，商店又晚一周才关）。词条页里有两类结构化信息：

       {{ActInfo|2026|10|09|2026|10|23|2026|10|30|活动名称=…|n=true}}
                开始        关卡结束     兑换结束

       ◆「雷亚-伊比利亚」开启时间：10月09日 12:00 - 10月23日 03:59

   抓取条件见 references/arknights.md。

3. **详细介绍（`note`）** 取自词条页 `== 活动简介 ==` 段落的纯文本
   （「详细公告见：……活动关卡开启时间：◆…」），不再使用日历里的
   「子阶段/寻访结束：日期」占位说明。全量重建（`--full`）时会为所有历史活动
   补齐简介并写入下面的解析缓存。
"""

from __future__ import annotations

import datetime as dt
import hashlib
import html
import re
import time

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
_DECOR_PREFIX = re.compile(r"^(?:微型故事集|SideStory|故事集|限时活动|联动|复刻|合作)")
_DECOR_SUFFIX = re.compile(r"(?:限时登录活动|限时登录|限时活动|活动)$")
_BRACKET = re.compile(r"[「『【]([^」』】]+)[」』】]")
# 旧式标题「SideStory 骑兵与猎人」→ 词条页 SideStory「骑兵与猎人」
_OLD_STYLE = re.compile(r"^(SideStory|故事集|微型故事集|危机合约|联动|合作)\s+(.+)$")
_REDIRECT = re.compile(r"^\s*#(?:重定向|REDIRECT)\s*\[\[([^\]|#]+)")
# 词条页「活动简介」段落
_INTRO_SECTION = re.compile(
    r"^={2,}\s*活动简介\s*={2,}\s*$(.*?)(?=^={2}[^=\n].*?={2,}\s*$|\Z)", re.S | re.M)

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
    _page_delay_s = 0.0

    # ------------------------------------------------------------------ 主流程

    def fetch(self, cfg, pcfg, game_cfg, sync=None) -> ProviderResult:
        self._offset = int(cfg.get("timezone_offset_hours", 8))
        self._page_delay_s = 0.0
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
                 "enrichFromCache": 0, "intros": 0, "segments": 0, "actinfo": 0,
                 "prefetchFailed": 0}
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
            # 全量重建（--full）时同步补齐所有历史活动的词条页简介
            self._enrich(cfg, pcfg, records, events_by_idx, stats,
                         bulk=bool(sync and sync.get("full")))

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

        # 日历源只有日期粒度、没有精确时分：
        # 开始时间按「开始当天 06:00」，结束时间按「结束当天 04:00」（游戏内换日点）。
        # 若开始与结束是同一天，结束顺延到次日 04:00，避免 end <= start。
        start_dt = dt.datetime(start.year, start.month, start.day, 6, 0, 0)
        end_dt = dt.datetime(end.year, end.month, end.day, 4, 0, 0) if end else None
        if end_dt and end_dt <= start_dt:
            end_dt += dt.timedelta(days=1)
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

    def _enrich(self, cfg, pcfg, records, events_by_idx, stats, bulk=False) -> None:
        """给 EventCalendar 的粗粒度条目补上词条页的 ActInfo、分段与活动简介。

        替换而不是追加：EventCalendar 的「结束日」其实是兑换截止日，
        直接用来发「结束前 N 天」会把已经关掉的关卡当成还在开。

        分两步，顺序不能反：
        ① 本地解析缓存命中就套用，**不看活动是否还在进行**。
           一旦漏了这一步，活动结束的次日就抓不到精修值，end 会从「关卡结束」
           回退成 EventCalendar 的「兑换截止」——已过期的触发点被重新拖回
           补发窗口，凭空多出一条「补发」，同日还会被判成一次改期。
        ② 只有进行中、或刚结束 grace 天内的活动才发请求刷新缓存。
           bulk=True（`fetch --full` 全量重建）时改为给所有历史活动补齐词条页简介
           （缓存里已有 intro 字段的跳过），请求之间加延时防止被 wiki 限流。
        """
        tz = dt.timezone(dt.timedelta(hours=self._offset))
        now = dt.datetime.now(tz)
        cats = set(pcfg.get("enrich_categories") or ["activity"])
        tolerance = dt.timedelta(days=int(pcfg.get("actinfo_tolerance_days", 5)))
        limit = int(pcfg.get("max_enrich", 8))
        # 结束后仍允许抓取的宽限天数，需覆盖补发窗口（late_window_days）
        grace = dt.timedelta(days=int(pcfg.get("enrich_after_end_days", 3)))
        delay_ms = float(pcfg.get("enrich_delay_ms", 0) or 0)
        if bulk and delay_ms <= 0:
            delay_ms = 250
        self._page_delay_s = max(0.0, delay_ms) / 1000.0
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
        traced_intro: dict[str, bool] = {}  # idx -> 主活动是否带回活动简介
        for rec in eligible:
            base = events_by_idx[rec["idx"]][0]
            ckey = f"{base['title']}|{rec['start'].date().isoformat()}"
            cached = store["items"].get(ckey)
            if not cached:
                continue
            if "复刻" in base["title"] and not cached.get("actinfo"):
                # 复刻活动必须命中带 ActInfo 的复刻词条页，原活动页的旧缓存不可信
                continue
            intro = cached.get("intro", "") or ""
            traced[rec["idx"]] = self._apply(
                rec, base, cached.get("page", ""),
                self._load_actinfo(cached.get("actinfo")),
                self._load_segments(cached.get("segments")),
                events_by_idx, intro=intro)
            traced_intro[rec["idx"]] = bool(intro)
            applied.add(rec["idx"])
            stats["enrichFromCache"] += 1

        # ② 抓取刷新：日常只在进行中/刚结束的活动上花请求；全量重建时补齐历史简介
        if bulk:
            # 只补缓存里还没有 intro 的条目（含显式空串 = 已查过且页面无活动简介段落）
            targets = []
            for rec in eligible:
                base = events_by_idx[rec["idx"]][0]
                ckey = f"{base['title']}|{rec['start'].date().isoformat()}"
                if "intro" not in (store["items"].get(ckey) or {}):
                    targets.append(rec)
            # 批量预取候选词条页，避免逐页请求触发 biligame 的 HTTP 567 限流
            self._prefetch_pages(cfg, pcfg, cache, targets, events_by_idx, stats)
            unresolved = []
            for rec in targets:
                base = events_by_idx[rec["idx"]][0]
                page, _, _ = self._resolve_page(
                    cfg, pcfg, base["title"], rec["start"].date(),
                    tolerance, cache, stats, allow_fetch=False)
                if not page:
                    unresolved.append(rec)
            if unresolved and not stats.get("prefetchFailed"):
                # 主页面候选全部落空时，再批量预取 /2、/3 子页面候选
                sub_titles, seen = [], set()
                for rec in unresolved:
                    base = events_by_idx[rec["idx"]][0]
                    for c in self._page_candidates(base["title"]):
                        for extra in (f"{c}/2", f"{c}/3"):
                            if extra not in seen:
                                seen.add(extra)
                                sub_titles.append(extra)
                self._prefetch_batch(cfg, pcfg, cache, sub_titles, stats)
        else:
            targets = [rec for rec in eligible
                       if to_game_tz(rec["start"], self._offset) <= now
                       <= to_game_tz(rec["end"], self._offset) + grace]
        stats["enrichCandidates"] = len(targets)
        if bulk:
            limit = len(targets)

        for n, rec in enumerate(targets[:limit], 1):
            base = events_by_idx[rec["idx"]][0]
            ckey = f"{base['title']}|{rec['start'].date().isoformat()}"
            known_page = (store["items"].get(ckey) or {}).get("page", "")
            page, wikitext, actinfo = self._resolve_page(
                cfg, pcfg, base["title"], rec["start"].date(),
                tolerance, cache, stats, prefer=known_page,
                allow_fetch=not bulk)

            if not wikitext:
                # 抓取失败（限流/超时）：缓存已在第①步用过，这里不再退化成粗粒度日期
                if rec["idx"] not in applied:
                    stats["pageMissed"] += 1
                if bulk and not stats.get("prefetchFailed"):
                    # 全量重建下确认真没有可用的词条页：清掉旧格式缓存（可能来自错误的期次）
                    if store["items"].pop(ckey, None) is not None:
                        store["dirty"] = True
                continue

            intro = self._extract_intro(wikitext)
            segments = self._extract_segments(
                wikitext, (actinfo or {}).get("start", rec["start"]).year)
            store["items"][ckey] = {
                "page": page,
                "actinfo": self._dump_actinfo(actinfo),
                "segments": self._dump_segments(segments),
                "intro": intro,
                "savedAt": now.isoformat(),
            }
            store["dirty"] = True
            traced[rec["idx"]] = self._apply(
                rec, base, page, actinfo, segments, events_by_idx, intro=intro)
            traced_intro[rec["idx"]] = bool(intro)
            # 批量补齐时定期落盘，被限流打断后可续跑（已有 intro 的不会重抓）
            if bulk and n % 5 == 0:
                self._save_store(store, pcfg)

        # 同一活动可能先套缓存、再被新抓取覆盖，统计按最终形态算一次
        stats["enriched"] = len(traced)
        stats["intros"] = sum(1 for has in traced_intro.values() if has)
        stats["segments"] = sum(max(0, len(events_by_idx[i]) - 1) for i in traced)
        stats["actinfo"] = sum(1 for has in traced.values() if has)

        if store["dirty"]:
            self._save_store(store, pcfg)

    def _apply(self, rec, base, page, actinfo, segments, events_by_idx, intro="") -> bool:
        """用一份词条页解析结果重建该 EC 条目的事件（替换，不追加）。

        主活动的 `note` 用词条页「活动简介」原文（intro），没有简介时退回
        日历源的短备注；不再把「词条页 X（ActInfo）」这类内部信息写进详情。
        返回是否带回了 ActInfo，供调用方统计。
        """
        main_start, main_end, act_name = self._main_window(rec, actinfo)
        # 短名从日历标题取，不用 ActInfo 的「活动名称」（wiki 有笔误，如生路复刻写成巴别塔复刻）
        short = self._short_name(base["title"])

        # 与主活动窗口完全重合的分段不单独发，但把名字记进主活动备注
        same = [n for n, s, e, _ in segments if (s, e) == (main_start, main_end)]
        note = intro or base.get("note", "")
        if same:
            note = (note + "；" if note else "") + "首段：" + "／".join(same)

        rebuilt = [self._event(
            rec, base, key="main", title=base["title"],
            start=main_start, end=main_end, category=base["category"], note=note)]

        # 兑换期：EventCalendar 的 end 才是兑换截止，通常晚于关卡结束
        if actinfo and actinfo.get("exchange_end") and main_end:
            if actinfo["exchange_end"] > main_end:
                rebuilt.append(self._event(
                    rec, base, key="shop", title=f"{short}·兑换截止",
                    start=main_start, end=actinfo["exchange_end"],
                    category="update", parent=base["title"], observe=["end"],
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
        # 带回活动简介（含显式空串「查过但页面没有简介」）的条目是历史资料，长期保留；
        # 只有旧格式缓存按 enrich_cache_days 过期。
        items = {k: v for k, v in items.items()
                 if "intro" in v or (v.get("savedAt") or "") >= cutoff}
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

    # --------------------------------------------------------------- 活动简介

    @classmethod
    def _extract_intro(cls, wikitext: str) -> str:
        """词条页 `== 活动简介 ==` 段落的纯文本（多行，按段落/换行分行）。

        例：未许之地复刻 →
        「详细公告见：【活动预告】SideStory「未许之地」复刻即将开启
          活动时间：12月16日 04:00 - 12月30日 03:59
          …
          活动关卡开启时间：
          ◆「天空生活展会」&「逃离哥伦比亚」：12月16日 04:00 - 12月26日 03:59」
        """
        if not wikitext:
            return ""
        m = _INTRO_SECTION.search(wikitext)
        if not m:
            return ""
        sec = m.group(1)
        sec = re.sub(r"<!--.*?-->", "", sec, flags=re.S)
        sec = re.sub(r"<ref[^>]*?/>", "", sec)
        sec = re.sub(r"<ref[^>]*>.*?</ref>", "", sec, flags=re.S)
        sec = re.sub(r"<br\s*/?>", "\n", sec, flags=re.I)
        sec = re.sub(r"</(?:p|div|li|tr|h[1-6]|center)>", "\n", sec, flags=re.I)
        sec = re.sub(r"<[^>]+>", "", sec)
        # 去掉模板（如 {{提示|…}}），由内向外反复剥
        for _ in range(5):
            trimmed = re.sub(r"\{\{[^{}]*\}\}", "", sec)
            if trimmed == sec:
                break
            sec = trimmed
        sec = re.sub(r"\[\[(?:文件|File|Image|分类|Category):[^\]]*\]\]", "", sec, flags=re.I)
        sec = re.sub(r"\[\[(?:[^\]|]*\|)?([^\]]*)\]\]", r"\1", sec)
        sec = re.sub(r"\[{2,}", "[", sec)
        sec = re.sub(r"\]{2,}", "]", sec)
        sec = re.sub(r"\[https?://\S+\s+([^\]]*)\]", r"\1", sec)
        sec = re.sub(r"\[https?://\S+\]", "", sec)
        sec = sec.replace("'''", "").replace("''", "")
        sec = html.unescape(sec)
        lines = []
        for raw_line in sec.split("\n"):
            line = re.sub(r"[ \t\u00a0\u3000]+", " ", raw_line).strip()
            line = re.sub(r"^[：:*#]+\s*", "", line).strip()
            if line and (not lines or lines[-1] != line):
                lines.append(line)
        return "\n".join(lines)

    # --------------------------------------------------------------- 页面定位

    def _resolve_page(self, cfg, pcfg, title, ec_start, tolerance, cache, stats, prefer="",
                      allow_fetch=True):
        """标题 → 词条页 wikitext + ActInfo。

        wiki 的复刻/多期活动用 `/2`、`/3` 子页面区分，且老页面的 ActInfo 不会更新，
        所以必须用「ActInfo 开始日期 ≈ EventCalendar 开始日期」来校验选对页面。

        分两轮：先把所有直觉候选的**主页面**试完，再试子页面。否则
        `SideStory「昨日海」/2`、`/3` 这种必然不存在的组合会把试错配额吃光。

        prefer：上次精修成功命中的页面名。日常刷新直接打这一个页面（1 次请求），
        命中校验失败再回退到候选扫描，避免每次更新都把 9 个候选全试一遍。

        allow_fetch=False：只用已经批量预取进 cache 的页面，不发单页请求。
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
                if not allow_fetch:
                    continue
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
            # 没 ActInfo（老活动页面）：有活动简介或分段就接受。
            # 但复刻活动不能用原活动页面（简介里的「活动时间」是原活动的日期），
            # 必须命中带 ActInfo 且日期吻合的复刻页（如 未许之地复刻 / 怀黍离复刻）。
            if "复刻" in title:
                continue
            if self._extract_intro(wikitext) or self._extract_segments(wikitext, ec_start.year):
                return page, wikitext, None
        return None, None, None

    def _prefetch_pages(self, cfg, pcfg, cache, targets, events_by_idx, stats) -> None:
        """批量预取所有目标条目的候选主页面。"""
        titles, seen = [], set()
        for rec in targets:
            base = events_by_idx[rec["idx"]][0]
            for t in self._page_candidates(base["title"]):
                if t not in seen:
                    seen.add(t)
                    titles.append(t)
        self._prefetch_batch(cfg, pcfg, cache, titles, stats)

    def _prefetch_batch(self, cfg, pcfg, cache, titles, stats) -> None:
        """action=query 一次最多取 20 个词条页的 wikitext（跟随重定向）。

        比逐页 action=parse 请求少一个数量级：全量补齐历史简介时实测 218 个活动
        只需几十个请求，不会触发 wiki 的 HTTP 567 限流。
        """
        import urllib.parse
        api = pcfg.get("page_api") or DEFAULT_PAGE_API
        batch_size = max(1, min(20, int(pcfg.get("prefetch_batch_size", 20))))
        delay = float(pcfg.get("prefetch_delay_ms", 1200) or 0) / 1000.0
        todo = [t for t in titles if t and t not in cache]
        for i in range(0, len(todo), batch_size):
            batch = todo[i:i + batch_size]
            url = api + "?" + urllib.parse.urlencode({
                "action": "query", "prop": "revisions", "rvslots": "main",
                "rvprop": "content", "titles": "|".join(batch),
                "redirects": "1", "format": "json",
            })
            try:
                payload = http_get(url, cfg, timeout=pcfg.get("timeout", 40))
            except Exception:  # noqa: BLE001
                # 被 wiki 限流（HTTP 567）时立刻停手，剩余条目下次全量重建再补
                stats["prefetchFailed"] = stats.get("prefetchFailed", 0) + 1
                break
            if delay:
                time.sleep(delay)
            q = payload.get("query") or {}
            pages = {}
            for page in (q.get("pages") or {}).values():
                t = page.get("title") or ""
                if "missing" in page or not page.get("revisions"):
                    pages[t] = ""
                    continue
                rev = page["revisions"][0]
                slot = (rev.get("slots") or {}).get("main") or {}
                pages[t] = slot.get("*", slot.get("content", ""))
            alias = {}
            for item in (q.get("normalized") or []) + (q.get("redirects") or []):
                if item.get("from") and item.get("to"):
                    alias[item["from"]] = item["to"]
            for t in batch:
                cur, hops = t, 0
                while cur in alias and hops < 5:
                    cur = alias[cur]
                    hops += 1
                wt = pages.get(cur, "")
                cache[t] = (wt, self._parse_actinfo(wt) if wt else None)

    def _wikitext(self, cfg, pcfg, api, page, depth=0) -> str:
        import urllib.parse
        url = api + "?" + urllib.parse.urlencode({
            "action": "parse", "page": page, "prop": "wikitext", "format": "json"})
        try:
            payload = http_get(url, cfg, timeout=pcfg.get("timeout", 40))
        except Exception:  # noqa: BLE001
            payload = None
        if self._page_delay_s > 0:
            time.sleep(self._page_delay_s)
        if not payload or "error" in payload:
            return ""
        wt = ((payload.get("parse") or {}).get("wikitext") or {}).get("*", "")
        # 词条页可能是重定向（如「骑兵与猎人」→「SideStory「骑兵与猎人」」）
        m = _REDIRECT.match(wt or "")
        if m and depth < 2:
            return self._wikitext(cfg, pcfg, api, m.group(1).strip(), depth + 1)
        return wt

    @staticmethod
    def _page_candidates(title: str) -> list[str]:
        cands, seen = [], set()

        def add(x):
            x = (x or "").strip()
            if x and x not in seen:
                seen.add(x)
                cands.append(x)

        add(title)
        stripped = _DECOR_PREFIX.sub("", title).strip()
        add(stripped)
        is_rerun = "复刻" in title
        for m in _BRACKET.finditer(title):
            b = m.group(1).strip()
            add(b)
            if is_rerun:
                add(f"{b}复刻")
                add(f"{b}·复刻")
            add(f"SideStory「{b}」")
        old = _OLD_STYLE.match(title)
        if old:
            prefix, name = old.group(1), old.group(2).strip()
            add(f"{prefix}「{name}」")
            add(f"「{name}」")
            add(name)
            if is_rerun:
                add(f"{name}复刻")
        add(_DECOR_SUFFIX.sub("", stripped).strip())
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
