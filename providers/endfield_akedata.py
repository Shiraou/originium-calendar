#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""《明日方舟：终末地》· AKEData TableCfg（降级备份数据源）

    https://www.akedata.wiki/?plugin=v3_activity

页面本身是 SPA，数据来自 data.akedata.wiki 的 TableCfg 三张表 + 中文文本表。
活动名需要按 name.id 查 I18nTextTable_CN 回填（13 MB）。
"""

from __future__ import annotations

import datetime as dt
import re

from .base import CalendarProvider, ProviderResult, build_event, http_get, to_game_tz

TIME_RE = re.compile(r"^(\d{4})/(\d{1,2})/(\d{1,2})\s+(\d{1,2}):(\d{1,2}):(\d{1,2})$")
TABLE_ROOT = "https://data.akedata.wiki"


class EndfieldAkeDataProvider(CalendarProvider):
    game_id = "endfield"
    provider_id = "akedata"
    display_name = "AKEData 活动总览（终末地）"

    def fetch(self, cfg, pcfg, game_cfg, sync=None) -> ProviderResult:
        offset = int(cfg.get("timezone_offset_hours", 8))
        manifest = http_get(pcfg.get("manifest_url") or f"{TABLE_ROOT}/manifest.json", cfg)
        urls, version = self._resolve_tables(manifest, cfg)

        sync = sync or {}
        cutoff = str(sync.get("cutoff") or "")
        archived_ids = sync.get("archived_ids") or ()

        act_table = http_get(urls["ActivityTable"], cfg)
        time_table = http_get(urls["TimeRangeTable"], cfg)
        tag_table = http_get(urls["ActivityTagTable"], cfg) if pcfg.get("include_tags") else {}
        i18n = http_get(urls["I18nTextTable_CN"], cfg, timeout=pcfg.get("timeout", 90))

        def resolve_name(ref):
            if isinstance(ref, str):
                return ref.strip()
            if isinstance(ref, dict):
                txt = (ref.get("text") or "").strip()
                return txt or (i18n.get(str(ref.get("id")), "") or "").strip()
            return ""

        def pick_range(row):
            ranges = (time_table.get(row.get("timeId") or "") or {}).get("timeRangeList") or []
            for r in ranges:
                if r.get("openTime") and r.get("closeTime"):
                    return r.get("openTime"), r.get("closeTime")
            for r in ranges:
                if r.get("openTime"):
                    return r.get("openTime"), r.get("closeTime") or ""
            return "", ""

        stats = {"total": 0, "ok": 0, "missing_time": 0, "bad_time": 0,
                 "permanent": 0, "skippedHistory": 0}
        events = []
        for activity_id, row in (act_table or {}).items():
            if not isinstance(row, dict):
                continue
            stats["total"] += 1
            open_raw, close_raw = pick_range(row)
            start = self._parse(open_raw, offset)
            end = self._parse(close_raw, offset)
            if not open_raw and not close_raw:
                stats["missing_time"] += 1
                continue
            if not start:
                stats["bad_time"] += 1
                continue
            if end and end <= start:
                # 结束早于等于开始属脏数据，直接丢弃（不能退化成常驻，否则永久留在日历里）
                stats["bad_time"] += 1
                continue
            # 增量：已归档、且结束日早于 cutoff 的历史条目直接跳过（不再解析名称/标签）
            if cutoff and end and end.date().isoformat() < cutoff \
                    and f"{self.provider_id}:{activity_id}" in archived_ids:
                stats["skippedHistory"] += 1
                continue
            name = resolve_name(row.get("name")) or activity_id
            tags = []
            if tag_table:
                tags = [resolve_name((tag_table.get(t) or {}).get("name")) or t
                        for t in (row.get("tagIds") or [])]
            events.append(build_event(
                game_id=self.game_id,
                provider_id=self.provider_id,
                event_id=activity_id,
                title=name,
                start=start, end=end,
                category=",".join(tags) if tags else "",
                permanent=end is None,
                status="",
                note="来源：AKEData 活动总览（游戏数据表）",
                url=f"https://www.akedata.wiki/?plugin=v3_activity",
            ))
            stats["ok"] += 1
            if end is None:
                stats["permanent"] += 1

        if not events and not stats["skippedHistory"]:
            raise RuntimeError("AKEData 解析到 0 条活动")
        return ProviderResult(events, version=version, degraded="", stats=stats,
                              allow_empty=stats["skippedHistory"] > 0)

    def _resolve_tables(self, manifest: dict, cfg: dict):
        versions = manifest.get("versions") or []
        if not versions:
            raise RuntimeError("manifest.json 中没有可用版本")
        latest = manifest.get("latest")
        ordered = sorted(versions, key=lambda v: (v.get("id") == latest,
                                                  v.get("publishedAt") or ""), reverse=True)
        need = ["ActivityTable", "ActivityTagTable", "TimeRangeTable", "I18nTextTable_CN"]
        errors = []
        for ver in ordered[:3]:
            path = (ver.get("tableCfgPath") or "").strip("/")
            if not path:
                continue
            urls = {n: f"{TABLE_ROOT}/{path}/{n}.json" for n in need}
            try:
                probe = http_get(urls["ActivityTable"], cfg)
                if isinstance(probe, dict) and probe:
                    return urls, ver.get("id", "unknown")
            except Exception as exc:  # noqa: BLE001
                errors.append(f"{ver.get('id')}: {exc}")
        raise RuntimeError("所有候选版本均不可用 -> " + " | ".join(errors))

    @staticmethod
    def _parse(value, offset: int):
        m = TIME_RE.match((value or "").strip())
        if not m:
            return None
        y, mo, d, h, mi, s = (int(x) for x in m.groups())
        try:
            return to_game_tz(dt.datetime(y, mo, d, h, mi, s), offset)
        except ValueError:
            return None
