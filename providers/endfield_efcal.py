#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""《明日方舟：终末地》· ef-cal 版本日历公开 API（首选数据源）

    GET https://ef-cal.mogujun.icu/api/v1/events

免密、CORS *、单次请求约 68 KB，返回 ISO 8601 带时区偏移的时间。
注意：同一响应里 +00:00（卡池类）与 +08:00（人工整理类）混用，必须时区感知解析。

三类事件的区分（实测 84 条）：

* `end` 有值                    → 普通区间事件
* `end` 为空 + `permanent=true` → 真常驻，永远保留
* `end` 为空 + `permanent=false` → **点事件**（4 条「内容更新」，milestone=true）

第三类以前被 `permanent=end is None` 强行当常驻，于是永不进入冻结窗口、永远堆在日历里。
现在按点事件处理：`end = start`，只发「开始」观测点，到点自然过期。
"""

from __future__ import annotations

import datetime as dt

from .base import CalendarProvider, ProviderResult, build_event, http_get, to_game_tz


class EndfieldEfCalProvider(CalendarProvider):
    game_id = "endfield"
    provider_id = "ef-cal"
    display_name = "ef-cal 版本日历（终末地）"

    def fetch(self, cfg, pcfg, game_cfg, sync=None) -> ProviderResult:
        endpoint = pcfg.get("endpoint") or "https://ef-cal.mogujun.icu/api/v1/events"
        offset = int(cfg.get("timezone_offset_hours", 8))
        wanted = [c for c in (game_cfg.get("categories") or []) if c]

        payload = http_get(endpoint, cfg, timeout=pcfg.get("timeout", 40))
        if not payload.get("success"):
            err = payload.get("error") or {}
            raise RuntimeError(f"{err.get('code', 'API_ERROR')}: {err.get('message', '接口返回失败')}")
        if str(payload.get("apiVersion", "1")) != "1":
            raise RuntimeError(f"apiVersion 意外变更：{payload.get('apiVersion')}")

        source = payload.get("source") or {}
        mode = source.get("mode", "")
        # partial/fallback 都说明上游不完整，标记降级但不阻断
        degraded = "" if mode == "origin" else f"上游状态 source.mode={mode}"
        if source.get("partial"):
            degraded += "（partial=true，部分数据由本地补齐）"

        sync = sync or {}
        cutoff = str(sync.get("cutoff") or "")
        archived_ids = sync.get("archived_ids") or ()

        raws = (payload.get("data") or {}).get("events") or []
        # overlayFor 存的是父活动 id，先建 id -> 标题的表，便于给「内容更新」标注归属
        titles = {str(r.get("id")): (r.get("title") or "") for r in raws if r.get("id")}

        stats = {"total": 0, "ok": 0, "missing_time": 0, "bad_time": 0,
                 "permanent": 0, "point": 0, "startUnknown": 0, "skippedHistory": 0}
        events = []
        for raw in raws:
            stats["total"] += 1
            if wanted and raw.get("category") not in wanted:
                continue
            start = self._parse(raw.get("start"), offset)
            end = self._parse(raw.get("end"), offset)
            if not start:
                stats["missing_time"] += 1
                continue
            if end and end <= start:
                # 结束早于等于开始属脏数据。以前退化成常驻，会永久留在日历里发不出也删不掉。
                stats["bad_time"] += 1
                continue

            eid = str(raw.get("id") or raw.get("title") or len(events))
            permanent = bool(raw.get("permanent"))
            point = end is None and not permanent
            # 增量：已归档、且结束日早于 cutoff 的历史条目直接跳过
            end_eff = end if end is not None else (start if point else None)
            if cutoff and end_eff and end_eff.date().isoformat() < cutoff \
                    and f"{self.provider_id}:{eid}" in archived_ids:
                stats["skippedHistory"] += 1
                continue
            if point:
                end = start                       # 点事件：当天即为终点，过了增量窗口即冻结进历史
                stats["point"] += 1
            if raw.get("startUnknown"):
                stats["startUnknown"] += 1

            notes = []
            parent_id = raw.get("overlayFor")
            parent_title = titles.get(str(parent_id)) if parent_id else ""
            if parent_title:
                notes.append(f"{parent_title} 的内容更新")
            if raw.get("startUnknown"):
                notes.append(raw.get("startLabel") or "开始时间待官方公布")
            if not notes and (raw.get("sourceNote") or raw.get("description")):
                notes.append(raw.get("sourceNote") or raw.get("description"))

            events.append(build_event(
                game_id=self.game_id,
                provider_id=self.provider_id,
                event_id=eid,
                title=raw.get("title") or raw.get("id") or "(未命名)",
                start=start, end=end,
                category=raw.get("category") or "",
                permanent=permanent,
                status=raw.get("status") or "",
                note="；".join(notes),
                url=raw.get("image") or "",
                observe=["start"] if point else None,
                parent=parent_title,
            ))
            stats["ok"] += 1
            if permanent:
                stats["permanent"] += 1

        if not events and not stats["skippedHistory"]:
            raise RuntimeError("ef-cal 返回 0 条可用事件")
        version = (payload.get("data") or {}).get("activeVersionKey") or "-"
        return ProviderResult(events, version=version, degraded=degraded, stats=stats,
                              allow_empty=stats["skippedHistory"] > 0)

    @staticmethod
    def _parse(value, offset: int):
        if not value:
            return None
        try:
            parsed = dt.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        except ValueError:
            return None
        return to_game_tz(parsed, offset)
