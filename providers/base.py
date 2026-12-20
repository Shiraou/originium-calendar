#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""游戏日历数据源适配器基类。

新增一个数据源 = 在本目录写一个继承 CalendarProvider 的类，并在 __init__.py 注册。
主程序只依赖本文件定义的接口，不关心具体游戏。
"""

from __future__ import annotations

import datetime as dt
import json
import re
import time
import urllib.error
import urllib.request

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

# 16 位以上的整数 id 会被 JSON 精度破坏，统一转成字符串
_BIG_ID_RE = re.compile(r'("id"\s*:\s*)(-?\d{16,})(?=\s*[,}])')


def http_get(url: str, cfg: dict, timeout: float | None = None, expect_json: bool = True):
    """带重试的 GET。全部失败抛 RuntimeError。"""
    timeout = float(timeout or cfg.get("http_timeout", 30))
    retries = int(cfg.get("http_retries", 3))
    backoff = float(cfg.get("retry_backoff_seconds", 2))
    last = "unknown"
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read()
            if not expect_json:
                return raw.decode("utf-8", errors="replace")
            text = raw.decode("utf-8", errors="replace")
            if len(raw) >= 128 * 1024:
                return json.loads(text)
            return json.loads(_BIG_ID_RE.sub(r'\1"\2"', text))
        except urllib.error.HTTPError as exc:
            last = f"HTTP {exc.code}"
        except Exception as exc:  # noqa: BLE001
            last = str(exc)
        if attempt < retries:
            time.sleep(backoff * attempt)
    raise RuntimeError(f"{last} <- {url}")


def head_ok(url: str, cfg: dict, timeout: float | None = None) -> int:
    """只确认站点存活，返回状态码。失败抛异常。"""
    return http_get(url, cfg, timeout=timeout, expect_json=False)


def to_game_tz(value: dt.datetime, offset_hours: int) -> dt.datetime:
    """把 tz-aware 时间换算到游戏时区。naive 时间按游戏时区解释。"""
    if value.tzinfo is None:
        return value.replace(tzinfo=dt.timezone(dt.timedelta(hours=offset_hours)))
    return value.astimezone(dt.timezone(dt.timedelta(hours=offset_hours)))


def build_event(*, game_id: str, provider_id: str, event_id: str, title: str,
                start: dt.datetime | None = None, end: dt.datetime | None = None,
                category: str = "", permanent: bool = False, status: str = "",
                note: str = "", url: str = "", observe: list[str] | None = None,
                parent: str = "") -> dict:
    """构造规范化事件。start/end 必须是已换算到游戏时区的 datetime。

    observe  限定只在这些锚点上提醒（如 ["end"] 表示只要「结束」观测点）。
             留空 = 按全局配置的全部观测点。
    parent   子分段所属的活动名，便于展示与追溯；不参与去重。
    """
    fmt = lambda d: d.strftime("%Y-%m-%d %H:%M:%S")  # noqa: E731
    event = {
        "gameId": game_id,
        "provider": provider_id,
        # eventId 带 provider 前缀，避免跨源 id 撞车
        "eventId": f"{provider_id}:{event_id}",
        "title": title or event_id,
        "category": category,
        "start": fmt(start) if start else "",
        "end": fmt(end) if end else "",
        "startDate": start.date().isoformat() if start else "",
        "endDate": end.date().isoformat() if end else "",
        "permanent": permanent or end is None,
        "status": status,
        "note": note,
        "url": url,
    }
    if observe:
        event["observe"] = list(observe)
    if parent:
        event["parent"] = parent
    return event


class ProviderResult:
    """一次抓取的结果。"""

    def __init__(self, events: list[dict], version: str = "", degraded: str = "",
                 stats: dict | None = None, source_label: str = "",
                 allow_empty: bool = False):
        self.events = events
        self.version = version
        self.degraded = degraded          # 非空表示本次数据质量有问题（降级）
        self.stats = stats or {}
        self.source_label = source_label  # 展示用的来源名，留空则取事件的 provider
        # 上游有数据、但全部属于「已归档的历史条目」被跳过时，允许返回空事件列表，
        # 主程序会沿用归档快照，不视为抓取失败
        self.allow_empty = allow_empty

    def __bool__(self) -> bool:
        return bool(self.events)


class CalendarProvider:
    """所有数据源适配器必须实现的接口。"""

    game_id = ""        # 所属游戏，如 endfield
    provider_id = ""    # 数据源标识，如 ef-cal
    display_name = ""   # 展示名

    def fetch(self, cfg: dict, pcfg: dict, game_cfg: dict,
              sync: dict | None = None) -> ProviderResult:
        """抓取并规范化。失败请抛异常，由主程序切换到下一个数据源。

        cfg      全局配置
        pcfg     该数据源的私有配置（config.json 的 providers.<id>）
        game_cfg 该游戏的配置（config.json 的 games.<gameId>）
        sync     增量上下文（可选）：{"cutoff": "YYYY-MM-DD", "archived_ids": set()}
                 cutoff 之前已结束、且 eventId 已在归档里的条目属于冻结历史，
                 数据源应直接跳过、不再构建/精修，日常更新只处理活跃窗口与新增条目。
        """
        raise NotImplementedError
