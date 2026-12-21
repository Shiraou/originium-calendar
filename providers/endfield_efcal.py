#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""《明日方舟：终末地》· ef-cal 版本日历公开 API（首选数据源）

    GET https://ef-cal.mogujun.icu/api/v1/events

免密、CORS *、单次请求约 68 KB，返回 ISO 8601 带时区偏移的时间。
注意：同一响应里 +00:00（卡池类）与 +08:00（人工整理类）混用，必须时区感知解析。

三类事件的区分：

* `end` 有值                    → 普通区间事件
* `end` 为空 + `permanent=true` → 真常驻，永远保留
* `end` 为空 + `permanent=false` → **点事件**（「内容更新」，milestone=true）

第三类以前被 `permanent=end is None` 强行当常驻，于是永不进入冻结窗口、永远堆在日历里。
现在按点事件处理：`end = start`，只发「开始」观测点，到点自然过期。

### 只有开始时间（`end` 为空）的非点事件

上游对部分活动只给开始时间，结束写在 `endLabel`/`description` 里：

* 文案写明「常驻开放 / 长期开放 / 无限时」等 → 标记为常驻活动（`permanent=true`，无结束时间）；
* 文案是相对描述（如「恣游申领」：结束时间为「锻砧、行囊与蜜糖」之后第 2 个特许寻访结束时）
  → 仍按正常活动处理（保留原 category，例如 arsenal 申领），结束时间暂定为
  「本次数据更新时刻 + 30 天」，每次抓取都会重新计算并顺延。

### 详细介绍（`note`）

`note` 是详情弹窗里的「详细介绍」，取自上游 `description`（活动/卡池说明），
`description` 为空时才退回 `sourceNote`。相对结束时间的临时占位说明不写进 `note`。
"""

from __future__ import annotations

import datetime as dt
import re

from .base import CalendarProvider, ProviderResult, build_event, http_get, to_game_tz

# 只有开始时间且没有明确结束日期时，用「抓取时刻 + N 天」作为临时结束时间
DEFAULT_ROLLING_END_DAYS = 30

# endLabel / description 中表明「常驻开放」的文案
PERMANENT_HINT_RE = re.compile(
    r"(?:常驻|长期|永久)\s*(?:开放|有效|进行|可玩|可用|体验)"
    r"|无限时|不限时|无结束时间|不设结束|没有结束时间"
)

# 上游没有单独的季节分类；只有活动本身是赛季时，点状记录才进入赛季类型。
POINT_SEASON_TITLE_RE = re.compile(r"赛季")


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

        tz = dt.timezone(dt.timedelta(hours=offset))
        rolling_days = max(1, int(pcfg.get("missing_end_rolling_days", DEFAULT_ROLLING_END_DAYS)))
        # 本次数据更新的时刻 + 30 天；每次抓取重新计算，结束时间随之顺延
        rolling_end = (dt.datetime.now(tz) + dt.timedelta(days=rolling_days)).replace(
            second=0, microsecond=0)

        stats = {"total": 0, "ok": 0, "missing_time": 0, "bad_time": 0,
                 "permanent": 0, "permanentByLabel": 0, "rollingEnd": 0,
                 "point": 0, "startUnknown": 0, "skippedHistory": 0}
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
            title = raw.get("title") or raw.get("id") or "(未命名)"
            category = raw.get("category") or ""
            # 「战争回响」的赛季调度记录为上游 permanent 点位；补成 season
            # 只为保留“赛季”类型，不改变无结束时间 / 常驻排期的判定。
            if (category == "permanent" and permanent and not raw.get("end")
                    and POINT_SEASON_TITLE_RE.search(title)):
                category = "season"
            milestone = (bool(raw.get("milestone"))
                         or raw.get("category") == "update"
                         or raw.get("eventType") == "content-update")
            point = False
            rolling = False
            if end is None and not permanent:
                if milestone:
                    # 点事件：内容更新节点，当天即终点，只发开始观测点
                    point = True
                elif self._says_permanent(raw.get("endLabel"), raw.get("description"),
                                          raw.get("sourceNote")):
                    # 只有开始时间、文案写明常驻开放 → 标记为常驻活动
                    permanent = True
                    stats["permanentByLabel"] += 1
                else:
                    # 只有开始时间、结束为相对描述（如「…之后第 2 个特许寻访结束时」）：
                    # 按正常活动处理，结束时间暂定为数据更新时刻 30 天后，每次更新重新计算
                    end = rolling_end
                    rolling = True
                    stats["rollingEnd"] += 1
            if point:
                end = start                       # 点事件：当天即为终点，过了增量窗口即冻结进历史
                stats["point"] += 1
            # 增量：已归档、且结束日早于 cutoff 的历史条目直接跳过
            end_eff = end
            if cutoff and end_eff and end_eff.date().isoformat() < cutoff \
                    and f"{self.provider_id}:{eid}" in archived_ids:
                stats["skippedHistory"] += 1
                continue
            if raw.get("startUnknown"):
                stats["startUnknown"] += 1

            notes = []
            parent_id = raw.get("overlayFor")
            parent_title = titles.get(str(parent_id)) if parent_id else ""
            if parent_title:
                notes.append(f"{parent_title} 的内容更新")
            if raw.get("startUnknown"):
                notes.append(raw.get("startLabel") or "开始时间待官方公布")
            # 详细介绍：优先 description（活动/卡池说明），为空时才退回 sourceNote；
            # 相对结束时间的临时占位说明（rolling）只影响 end，不写进 note。
            intro = (raw.get("description") or "").strip() or (raw.get("sourceNote") or "").strip()
            if intro:
                notes.append(intro)

            events.append(build_event(
                game_id=self.game_id,
                provider_id=self.provider_id,
                event_id=eid,
                title=title,
                start=start, end=end,
                category=category,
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
    def _says_permanent(*texts) -> bool:
        blob = " ".join(str(t) for t in texts if t)
        return bool(blob and PERMANENT_HINT_RE.search(blob))

    @staticmethod
    def _parse(value, offset: int):
        if not value:
            return None
        try:
            parsed = dt.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        except ValueError:
            return None
        return to_game_tz(parsed, offset)
