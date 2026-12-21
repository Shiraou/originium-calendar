#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
ORIGINIUM CALENDAR 活动日历提醒器（通用）
==========================================

从已接入的游戏日历数据源读取活动/事件的开始与结束时间，按观测点生成提醒。
观测点默认：开始前 1 天 / 开始当天 / 结束前 2 天 / 结束前 1 天 / 结束当天。

`run` 一次跑完整个流程，没有后续确认步骤：
  1. 抓取 → 合并进全量归档（`data/cache/<gameId>.json`，历史只增不删）→ 排期
  2. 写出 `outbox/<日期>.md`（无到期提醒时写一行「无到期提醒」）
  3. 有提醒则写 `outbox/<日期>.qq.json`（待发送清单，由执行 agent 发送）
  4. 把这些条目记为「已提醒」写进 state
  5. 顺带清理超过 `retention_days` 的历史文件

归档与增量规则：
  * 不再丢弃已结束条目，所有历史记录都保留在快照里供页面展示；
  * 日常更新只扫描活跃窗口：已归档且结束日早于「今天 − incremental_window_days」
    的条目视为冻结历史，数据源直接跳过（不构建、不精修），主程序直接沿用旧值；
  * 提醒只在活跃窗口（未结束，或结束日在 late_window_days 内）上计算；
  * `--full` 可忽略增量提示做一次全量重建（结果仍合并进归档）。

数据源按 config.json 里每个游戏配置的 providers 顺序尝试，前一个失败自动切下一个。
新增游戏或数据源只需改 providers/ 与 config.json，本文件不用动。

用法：
  python calendar_reminder.py run                 # 抓取 + 排期 + 出文件 + 写状态 + 清理
  python calendar_reminder.py run --dry-run       # 只算不出文件、不写状态
  python calendar_reminder.py run --game endfield # 只跑某个游戏
  python calendar_reminder.py run --today 2026-11-03
  python calendar_reminder.py fetch               # 只更新归档缓存
  python calendar_reminder.py fetch --full        # 忽略增量，全量重建归档
  python calendar_reminder.py list                # 列出全部事件（含历史）
  python calendar_reminder.py prune               # 只做历史清理
  python calendar_reminder.py providers           # 列出已注册数据源

退出码：
  0 正常  1 降级运行（用了备份源/缓存/有跳过项）  2 严重失败（无任何可用数据）
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import sys
from pathlib import Path

SKILL_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SKILL_DIR))

import providers as provider_registry  # noqa: E402
from providers.base import ProviderResult  # noqa: E402

DATA_DIR = Path(os.environ.get("CALENDAR_DATA_DIR", SKILL_DIR / "data"))
CACHE_DIR = DATA_DIR / "cache"
STATE_FILE = DATA_DIR / "state" / "reminder_state.json"
OUTBOX_DIR = DATA_DIR / "outbox"
CONFIG_FILE = SKILL_DIR / "config.json"

DEFAULT_CONFIG = {
    "timezone_offset_hours": 8,
    # 观测点：anchor 前后第 N 天（0 = 当天）。同阶段内未发出的旧提醒会被新提醒覆盖。
    "observe_points": {"start_days_before": [1, 0], "end_days_before": [2, 1, 0]},
    "late_window_days": 3,
    # 增量窗口：已归档且结束日早于「今天 − N 天」的条目视为冻结历史，
    # 日常更新不再扫描/重建/精修它们；0 = 关闭增量（每次全量重建）
    "incremental_window_days": 7,
    "http_timeout": 30,
    "http_retries": 3,
    "retry_backoff_seconds": 2,
    "cache_max_age_hours": 72,
    "retention_days": 7,           # 日报/清单/已提醒记录的保留天数；0 = 不清理
    "channels": ["console", "file", "qq"],
    "qq_delivery": {"bot": "", "target": "", "note": "由执行 agent 填充"},
    "games": {},
    "providers": {},
}

# 需要外部 agent 实际发送的渠道。发送与否不回写状态：run 生成清单即结束。
EXTERNAL_CHANNELS = ("qq",)


def log(msg: str) -> None:
    print(msg, flush=True)


def atomic_write_text(path: Path, content: str) -> None:
    """Replace a JSON/text snapshot only after the full new file is flushed to disk."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    try:
        temporary.write_text(content, encoding="utf-8", newline="\n")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def load_config() -> dict:
    cfg = dict(DEFAULT_CONFIG)
    if CONFIG_FILE.exists():
        try:
            cfg.update(json.loads(CONFIG_FILE.read_text(encoding="utf-8")))
        except Exception as exc:  # noqa: BLE001
            log(f"[warn] config.json 读取失败，使用默认配置：{exc}")
    return cfg


def tz_of(cfg: dict) -> dt.timezone:
    return dt.timezone(dt.timedelta(hours=int(cfg.get("timezone_offset_hours", 8))))


def today_in_tz(cfg: dict) -> dt.date:
    return dt.datetime.now(tz_of(cfg)).date()


# ---------------------------------------------------------------- 抓取

def fetch_game(cfg: dict, game_id: str, game_cfg: dict,
               sync: dict | None = None) -> ProviderResult:
    """按 providers 顺序尝试，全部失败则回退本地缓存。

    sync 为增量上下文（cutoff / archived_ids），由 collect 依据归档快照生成并透传给数据源：
    已归档且早于 cutoff 的历史条目由数据源直接跳过，只构建活跃窗口与新增条目。
    """
    attempted, errors = [], []
    for pid in game_cfg.get("providers") or []:
        try:
            provider = provider_registry.build(pid)
        except KeyError as exc:
            errors.append(str(exc))
            continue
        attempted.append(pid)
        try:
            result = provider.fetch(cfg, (cfg.get("providers") or {}).get(pid, {}),
                                    game_cfg, sync)
            if not result and not result.allow_empty:
                raise RuntimeError("返回 0 条事件")
            result.source_label = result.source_label or pid
            skipped = int(result.stats.get("skippedHistory", 0))
            log(f"[fetch] {game_id} ← {pid}：本次构建 {len(result.events)} 条"
                + (f"（跳过已归档历史 {skipped} 条）" if skipped else "")
                + (f"（降级：{result.degraded}）" if result.degraded else ""))
            return result
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{pid}: {exc}")
            log(f"[warn] {game_id} 数据源 {pid} 失败：{exc}")

    snap = load_cache(game_id, cfg)
    if snap and not snap[1]:
        return ProviderResult(snap[0]["events"], version=snap[0].get("version", "cached"),
                              degraded=f"数据源 {', '.join(attempted) or '?'} 均失败（"
                                       f"{' | '.join(errors)}），已回退本地缓存快照",
                              stats=snap[0].get("stats", {}), source_label="cache")
    raise RuntimeError(f"{game_id} 所有数据源不可用且无有效缓存：{' | '.join(errors)}")


def _cache_events(game_id: str) -> list[dict]:
    """读取缓存快照里的全部事件（即归档内容）；无缓存/损坏返回空列表。"""
    try:
        snap = json.loads(_cache_file(game_id).read_text(encoding="utf-8"))
        return [e for e in (snap.get("events") or []) if isinstance(e, dict)]
    except Exception:  # noqa: BLE001
        return []


def event_key(e: dict) -> tuple[str, str]:
    return (str(e.get("provider") or ""), str(e.get("eventId") or e.get("title") or ""))


def merge_archive(archived: list[dict], fresh: list[dict]) -> tuple[list[dict], int, int]:
    """把本次抓到的活跃条目合并进归档：同 eventId 覆盖，新条目追加，历史原样保留。"""
    by_key: dict[tuple[str, str], dict] = {}
    for e in archived:
        by_key[event_key(e)] = e
    added = updated = 0
    for e in fresh:
        k = event_key(e)
        old = by_key.get(k)
        if old is None:
            added += 1
        elif old != e:
            updated += 1
        by_key[k] = e
    merged = sorted(by_key.values(),
                    key=lambda x: (x.get("start") or "", x.get("gameId") or "",
                                   x.get("eventId") or x.get("title") or ""))
    return merged, added, updated


def active_window(events: list[dict], today: dt.date, cfg: dict) -> list[dict]:
    """提醒只处理活跃窗口：未结束（含常驻）或结束日在补发宽限内的条目。

    已归档的历史条目永远在窗口之外，不再参与指纹/改期/提醒计算。
    """
    grace = max(int(cfg.get("late_window_days", 3)), 0)
    cutoff = (today - dt.timedelta(days=grace)).isoformat()
    out = []
    for e in events:
        end = str(e.get("endDate") or "")
        if not end or end >= cutoff:
            out.append(e)
    return out


def collect(cfg: dict, only_game: str | None = None,
            full: bool = False, persist_cache: bool = True) -> tuple[list[dict], dict, list[str]]:
    """抓取活跃窗口并合并进全量归档，返回 (全部归档事件, {gameId: meta}, 降级说明列表)。

    过期丢弃规则已移除：归档快照保留所有历史条目，缓存只增不减。
    日常增量：已归档且结束日早于「今天 − incremental_window_days」的条目不再扫描；
    full=True 时忽略增量提示，强制全量重建（重建结果同样合并进归档）。
    """
    today = today_in_tz(cfg)
    games = cfg.get("games") or {}
    window = int(cfg.get("incremental_window_days", 7))
    cutoff = (today - dt.timedelta(days=window)).isoformat() if window > 0 else ""
    all_events, metas, degraded = [], {}, []
    for game_id, game_cfg in games.items():
        if not game_cfg.get("enabled", True):
            continue
        if only_game and game_id != only_game:
            continue
        archived = [] if full else _cache_events(game_id)
        archived_ids = {str(e.get("eventId")) for e in archived if e.get("eventId")}
        # full=True 时也给数据源明确的「全量重建」信号：
        # 部分数据源会借此补齐历史条目的词条页简介等一次性资料。
        sync = {"cutoff": cutoff, "archived_ids": archived_ids, "full": bool(full)}
        result = fetch_game(cfg, game_id, game_cfg, sync)
        fresh = result.events
        fresh_n = len(fresh)
        name = game_cfg.get("displayName", game_id)
        primary = (list(game_cfg.get("providers") or []) or [""])[0]
        used = result.source_label or ""
        # 只有主数据源（或首次建库）的结果写入归档；备份源只在本次运行补位，
        # 不落盘，避免换源时把公告/备份条目混进历史归档造成重复。
        persist = (used == primary) or used == "cache" or (not archived and not full)
        if persist:
            events, added, updated = merge_archive(archived, fresh)
            pooled = events
        else:
            events, added, updated = archived, 0, 0
            pooled, _, _ = merge_archive(archived, fresh)
            log(f"[warn] {name} 主数据源不可用，本次用备份源 {used} 补位 "
                f"{len(pooled) - len(events)} 条（仅本轮有效，不写入归档）")
        result.events = events
        history_n = sum(1 for e in events
                        if cutoff and (e.get("endDate") or "") and e["endDate"] < cutoff)
        result.stats = {**result.stats, "archived": len(events), "refreshed": fresh_n,
                        "added": added, "updated": updated, "history": history_n,
                        "ephemeral": len(pooled) - len(events)}
        log(f"[archive] {name}：归档 {len(events)} 条（本次构建 {fresh_n}、新增 {added}、"
            f"更新 {updated}、跳过历史 {result.stats.get('skippedHistory', 0)}、"
            f"冻结历史 {history_n}）")
        all_events += pooled
        metas[game_id] = {"name": name,
                          "version": result.version, "stats": result.stats,
                          "provider": result.source_label or
                                      (result.events[0]["provider"] if result.events else "-")}
        if result.degraded:
            degraded.append(f"{name}：{result.degraded}")
        # 只有真正写入归档的结果才落盘；备份源补位（persist=False）时 result.events
        # 是全量重建下的空列表，绝不能拿它覆盖归档快照。
        if persist_cache and persist:
            save_cache(game_id, result, cfg)
    if not all_events:
        raise RuntimeError("没有启用任何游戏日历，或全部数据源返回空")
    return all_events, metas, degraded


# ---------------------------------------------------------------- 缓存

def _cache_file(game_id: str) -> Path:
    return CACHE_DIR / f"{game_id}.json"


def save_cache(game_id: str, result: ProviderResult, cfg: dict) -> None:
    atomic_write_text(_cache_file(game_id), json.dumps({
        "fetchedAt": dt.datetime.now(tz_of(cfg)).isoformat(),
        "version": result.version, "stats": result.stats, "events": result.events,
    }, ensure_ascii=False, indent=2))


def load_cache(game_id: str, cfg: dict):
    """返回 (snapshot, 过期原因)；无缓存返回 (None, ...)。"""
    f = _cache_file(game_id)
    if not f.exists():
        return None, "无缓存快照"
    snap = json.loads(f.read_text(encoding="utf-8"))
    age_h = (dt.datetime.now(tz_of(cfg))
             - dt.datetime.fromisoformat(snap["fetchedAt"])).total_seconds() / 3600
    if age_h > float(cfg.get("cache_max_age_hours", 72)):
        return snap, f"缓存已过期（{age_h:.1f}h）"
    return snap, ""


# ---------------------------------------------------------------- 排期

def norm_title(value: str) -> str:
    """归一化标题：全角转半角，只保留字母数字与汉字，去掉「」·空格等装饰。"""
    import unicodedata
    s = unicodedata.normalize("NFKC", value or "")
    return "".join(ch for ch in s if ch.isalnum())


def canonical_key(event: dict, state: dict) -> str:
    """跨数据源稳定的身份键：游戏 + 标题根 + 开始日期。

    不同数据源对同一活动的标题写法不同（ef-cal 是「墨分诸彩」引入活动，
    AKEData 是 墨分诸彩），这里用「子串兼容即视为同一活动」学习别名，
    并把学到的别名存进 state，保证切换数据源不会重复提醒。

    **同一数据源内部不做别名合并**：一个 provider 返回的相似标题几乎必然是
    不同实体（例如「昨日海」和「昨日海·兑换截止」），合并会让它们的指纹
    互相覆盖，进而每次运行都误判成「改期重发」。
    """
    title = norm_title(event.get("title"))
    gid = event.get("gameId", "")
    pid = event.get("provider", "")
    table = state.setdefault("aliases", {}).setdefault(gid, {})
    start = event.get("startDate")

    def _migrate(entry):
        if isinstance(entry, list):                     # 旧格式：root -> [变体...]
            entry = {"owners": {v: "" for v in entry}}
        entry.setdefault("owners", {})
        return entry

    # 单循环按插入顺序判「精确 / 子串」，不再额外加「精确优先」--
    # 实测那样反而会丢配对：ef-cal 把复刻批次写成「理智补给」第一期，akedata 一律写
    # 「理智补给」，精确优先会让不带期次的那条各自成根，跨源就对不上了（25 → 24 对）。
    for root, entry in table.items():
        entry = table[root] = _migrate(entry)           # 同 key 换值不改 size，可安全迭代
        owners = entry["owners"]
        if title == root:
            owners.setdefault(title, pid)
            return f"{gid}|{root}|{start}"
        matched = any(variant and owner != pid and (variant in title or title in variant)
                      for variant, owner in owners.items())
        if matched:
            owners.setdefault(title, pid)
            return f"{gid}|{root}|{start}"

    table[title] = {"owners": {title: pid}}
    return f"{gid}|{title}|{start}"

    table[title] = {"owners": {title: pid}}
    return f"{gid}|{title}|{start}"


def fingerprint(event: dict) -> str:
    raw = f"{event.get('title')}|{event.get('start')}|{event.get('end')}"
    return hashlib.md5(raw.encode("utf-8")).hexdigest()[:12]


def observe_points(cfg: dict) -> dict:
    """观测点配置：anchor -> [提前天数, ...]，0 表示当天。"""
    raw = cfg.get("observe_points") or {}
    return {
        "start": [int(x) for x in (raw.get("start_days_before") or [1, 0])],
        "end": [int(x) for x in (raw.get("end_days_before") or [2, 1, 0])],
    }


def event_code(anchor: str, lead: int) -> str:
    return f"{anchor.upper()}_DAY" if lead == 0 else f"{anchor.upper()}_PRE{lead}"


def kind_label(anchor: str, lead: int) -> str:
    zh = "开始" if anchor == "start" else "结束"
    return f"{zh}当天" if lead == 0 else f"{zh}前 {lead} 天"


def build_events(events: list[dict], today: dt.date, cfg: dict) -> list[dict]:
    """按观测点展开候选提醒。"""
    points = observe_points(cfg)
    out = []
    for ev in events:
        if not ev.get("startDate"):
            continue
        sd = dt.date.fromisoformat(ev["startDate"])
        ed = dt.date.fromisoformat(ev["endDate"]) if ev.get("endDate") else None
        only = ev.get("observe")          # 数据源可限定只用部分观测点（如兑换期只要结束提醒）
        for anchor, leads in points.items():
            if only and anchor not in only:
                continue
            if anchor == "end" and not ed:
                continue  # 常驻活动没有结束观测点
            base = sd if anchor == "start" else ed
            for lead in leads:
                trigger = base - dt.timedelta(days=lead)
                # 只有「结束」观测点可能因活动太短而落到开始日之前，此时收敛到开始日
                #（同组取最新的覆盖规则会把它合并掉）。「开始」观测点本来就早于开始日，不能钳。
                if anchor == "end" and trigger < sd:
                    trigger = sd
                out.append({**ev, "event": event_code(anchor, lead), "phase": anchor,
                            "anchor": anchor, "leadDays": lead,
                            "kind": kind_label(anchor, lead),
                            "triggerDate": trigger.isoformat()})
    return [e for e in out if dt.date.fromisoformat(e["triggerDate"]) == today]


def collect_due(events: list[dict], today: dt.date, cfg: dict, state: dict):
    late = int(cfg.get("late_window_days", 3))
    # notified 只记「已经产出过这条提醒」，与是否真的送达无关（run 生成清单即写）。
    notified = state.setdefault("notified", {})
    fps = state.setdefault("fingerprints", {})

    # 指纹按「事件」分别记录（eventId 带 provider 前缀，天然区分数据源）：
    # ① 只有同一数据源自己改期才算改期，换数据源（ef-cal ↔ akedata）的时间差异不算；
    # ② 同一个活动展开成多个窗口时（主活动 / 兑换截止 / 子分段），各窗口指纹互不覆盖，
    #    否则晚写入的会把先写入的盖掉，导致每次都判成「改期」。
    revised = 0
    for ev in events:
        ck, fp = canonical_key(ev, state), fingerprint(ev)
        fid = ev.get("eventId") or ev.get("provider", "")
        bucket = fps.setdefault(ck, {})
        old = bucket.get(fid)
        if old and old != fp:
            for k in [k for k in notified if k.startswith(f"{ck}|")]:
                notified.pop(k, None)
            revised += 1
            ev["revised"] = True
        bucket[fid] = fp

    candidates = build_events(events, today, cfg)
    for back in range(1, late + 1):
        candidates += build_events(events, today - dt.timedelta(days=back), cfg)

    # 覆盖规则：同一活动 + 同一阶段（start / end）内，只保留「最新」的那个观测点。
    # 例：结束前两天「两天后结束」没发出去，次日只发结束前一天「明天结束」，
    # 不会再补发已经过时的「两天后结束」。
    latest: dict[tuple[str, str], dict] = {}
    superseded = 0
    for e in candidates:
        group = (canonical_key(e, state), e["phase"])
        cur = latest.get(group)
        if cur is None:
            latest[group] = e
            continue
        if e["triggerDate"] > cur["triggerDate"]:
            latest[group] = e
            superseded += 1
        else:
            superseded += 1

    due = []
    for e in latest.values():
        ck = canonical_key(e, state)
        key = f"{ck}|{e['event']}|{e['triggerDate']}"
        if key in notified:
            continue
        due.append({**e, "key": key,
                    "late": dt.date.fromisoformat(e["triggerDate"]) != today,
                    "revised": e.get("revised", False)})
    due.sort(key=lambda e: (e["gameId"], e["triggerDate"], e["phase"], e["title"]))
    return due, revised, superseded


# ---------------------------------------------------------------- 渲染 / 投递

def render_markdown(due, today, metas, degraded) -> str:
    lines = [f"# ORIGINIUM CALENDAR · {today.isoformat()}", ""]
    for d in degraded:
        lines += [f"> ⚠️ **降级**：{d}", ""]
    if not due:
        lines += ["今日无到期提醒。", ""]
    else:
        by_game = {}
        for e in due:
            by_game.setdefault(e["gameId"], []).append(e)
        lines.append(f"共 {len(due)} 条：")
        for gid, items in by_game.items():
            name = metas.get(gid, {}).get("name", gid)
            lines += ["", f"## {name}", "",
                      "| 事件 | 类型 | 开始 | 结束 | 应触发日 | 备注 |",
                      "| --- | --- | --- | --- | --- | --- |"]
            for e in items:
                note = []
                if e.get("late"):
                    note.append("补发")
                if e.get("revised"):
                    note.append("时间已改期")
                lines.append(f"| {e['title']} | {e['kind']} | {e['start']} "
                             f"| {e['end'] or '常驻'} | {e['triggerDate']} "
                             f"| {'、'.join(note) or '-'} |")
        lines.append("")
    for gid, m in metas.items():
        s = m.get("stats", {})
        lines.append(f"- **{m.get('name', gid)}**：数据源 `{m.get('provider')}`，版本 `{m.get('version')}`，"
                     f"归档 {s.get('archived', 0)} 条（本次构建 {s.get('ok', 0)}/{s.get('total', 0)}"
                     + (f"，常驻 {s.get('permanent', 0)}" if s.get("permanent") else "")
                     + f"，跳过历史 {s.get('skippedHistory', 0)}"
                     + (f"，新增 {s.get('added', 0)}" if s.get("added") else "") + "）")
    return "\n".join(lines) + "\n"


def render_completion(today: dt.date, degraded: list[str]) -> str:
    """无到期提醒时的完成标记：一行说明。"""
    line = f"{today.isoformat()} 无到期提醒"
    if degraded:
        line += "（降级：" + "；".join(degraded) + "）"
    return line + "\n"


def dispatch(due, today, cfg, metas, degraded) -> list[str]:
    """写出今日结果文件与 QQ 待发清单。

    没有 ack，`run` 生成完就结束，所以两个产出物的约定要写死：
      - `outbox/<日期>.md` **必定产出**。有提醒是完整报告，无提醒是一行说明，
        文件存在即代表当天跑过、执行完成。
      - `outbox/<日期>.qq.json` 只在有条目时产出——它就是待发送内容本身，
        空清单会被误当成「要发一条空消息」。
    """
    channels = cfg.get("channels") or ["console"]
    results = []

    if "console" in channels or "stdout" in channels:
        log(render_markdown(due, today, metas, degraded))
        results.append("console: 已输出")

    if "file" in channels:
        OUTBOX_DIR.mkdir(parents=True, exist_ok=True)
        f = OUTBOX_DIR / f"{today.isoformat()}.md"
        if due:
            f.write_text(render_markdown(due, today, metas, degraded), encoding="utf-8")
            results.append(f"file: {f}（{len(due)} 条）")
        elif f.exists() and f.stat().st_size > 0:
            # 同一天重跑时不要把上午那份报告改写成一行空说明
            results.append(f"file: {f} 已有报告，保留不覆盖")
        else:
            f.write_text(render_completion(today, degraded), encoding="utf-8")
            results.append(f"file: {f}（无到期提醒）")

    for ch in EXTERNAL_CHANNELS:
        if ch not in channels:
            continue
        if not due:
            results.append(f"{ch}: 无到期提醒，不生成清单")
            continue
        OUTBOX_DIR.mkdir(parents=True, exist_ok=True)
        f = OUTBOX_DIR / f"{ch}-{today.isoformat()}.json"
        f.write_text(json.dumps({
            "channel": ch, "date": today.isoformat(),
            "createdAt": dt.datetime.now(tz_of(cfg)).isoformat(),
            "delivery": cfg.get("qq_delivery", {}),
            "meta": {"games": metas, "degraded": degraded},
            "items": [{
                "key": e["key"], "gameId": e["gameId"], "gameName": metas.get(e["gameId"], {}).get("name", e["gameId"]),
                "title": e["title"], "event": e["event"], "kind": e["kind"],
                "phase": e["phase"], "anchor": e["anchor"], "leadDays": e["leadDays"],
                "start": e["start"], "end": e["end"], "triggerDate": e["triggerDate"],
                "category": e.get("category", ""), "permanent": e.get("permanent", False),
                "late": e.get("late", False), "revised": e.get("revised", False),
                "note": e.get("note", ""),
            } for e in due],
        }, ensure_ascii=False, indent=2), encoding="utf-8")
        results.append(f"{ch}: 清单 {f}（{len(due)} 条）")
    return results


# ---------------------------------------------------------------- 命令

def cmd_run(cfg, args) -> int:
    today = dt.date.fromisoformat(args.today) if args.today else today_in_tz(cfg)
    run_cfg = cfg
    if args.dry_run:
        run_cfg = {**cfg, "providers": {
            pid: {**pcfg, "_read_only_cache": True}
            for pid, pcfg in (cfg.get("providers") or {}).items()
        }}
    try:
        events, metas, degraded = collect(run_cfg, getattr(args, "game", None),
                                          full=getattr(args, "full", False),
                                          persist_cache=not args.dry_run)
    except Exception as exc:  # noqa: BLE001
        log(f"[fatal] {exc}")
        return 2

    # 提醒只在活跃窗口上计算：历史归档条目不再参与指纹/改期/补发判断
    hot = active_window(events, today, cfg)
    archived_n = sum(int((m.get("stats") or {}).get("archived", 0)) for m in metas.values())
    extra_n = max(0, len(events) - archived_n)
    log(f"[scope] 归档 {archived_n} 条"
        + (f"（备份源本轮补位 {extra_n} 条）" if extra_n else "")
        + f" → 活跃窗口 {len(hot)} 条（冻结历史 {len(events) - len(hot)} 条不参与提醒）")
    state = load_state()
    due, revised, superseded = collect_due(hot, today, cfg, state)
    log(f"[{today.isoformat()}] 到期提醒 {len(due)} 条"
        + (f"（含 {revised} 条改期重发）" if revised else "")
        + (f"，覆盖过期观测点 {superseded} 条" if superseded else ""))

    if args.dry_run:
        log(render_markdown(due, today, metas, degraded))
        log("[dry-run] 未写出文件、未写入提醒记录")
        return 1 if degraded else 0

    for r in dispatch(due, today, cfg, metas, degraded):
        log(f"[dispatch] {r}")

    if due:
        mark_notified(state, due)
        log(f"[state] 记为已提醒 {len(due)} 条（run 即终态，不等发送确认）")
    save_state(state)

    for d in degraded:
        log(f"[warn] 降级：{d}")

    try:
        cmd_prune(cfg, argparse.Namespace(today=today.isoformat()))
    except Exception as exc:  # noqa: BLE001
        log(f"[warn] 清理历史文件失败（不影响本次提醒）：{exc}")
    return 1 if degraded else 0


def mark_notified(state: dict, due: list[dict]) -> None:
    """记录「这条提醒已经产出过」，用于避免重复提醒。不追踪是否真的送达。"""
    for e in due:
        state["notified"][e["key"]] = {
            "notifiedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
            "triggerDate": e["triggerDate"], "event": e["event"],
            "title": e["title"], "gameId": e["gameId"], "late": e.get("late", False),
        }


def load_state() -> dict:
    state = {"notified": {}, "fingerprints": {}}
    if STATE_FILE.exists():
        try:
            state.update(json.loads(STATE_FILE.read_text(encoding="utf-8")))
        except Exception:  # noqa: BLE001
            pass
    # 旧版本用 sent 记录、且带 ack 两段式；语义已改为「已提醒」，迁移一次
    legacy = state.pop("sent", None)
    if legacy:
        bucket = state.setdefault("notified", {})
        for k, v in legacy.items():
            v = dict(v) if isinstance(v, dict) else {}
            v.pop("channel", None)
            if "notifiedAt" not in v and v.get("sentAt"):
                v["notifiedAt"] = v.pop("sentAt")
            bucket.setdefault(k, v)
    state.setdefault("notified", {})
    state.setdefault("fingerprints", {})
    return state


def save_state(state: dict) -> None:
    atomic_write_text(STATE_FILE, json.dumps(state, ensure_ascii=False, indent=2))


_DATE_IN_NAME = re.compile(r"(\d{4}-\d{2}-\d{2})")


def cmd_prune(cfg, args) -> int:
    """清理超过保留期的历史文件与已提醒记录。

    `run` 结束时自动调用一次（滚动保留），也可单独执行。
    判定依据是文件名里的日期：`outbox/<日期>.md`、`outbox/qq-<日期>.json`，
    以及旧版遗留的 `outbox/pending/`、`outbox/sent/` 里的文件。
    """
    today = dt.date.fromisoformat(args.today) if args.today else today_in_tz(cfg)
    days = int(cfg.get("retention_days", 7))
    if days <= 0:
        log("[prune] retention_days=0，跳过清理")
        return 0
    cutoff = today - dt.timedelta(days=max(0, days - 1))   # 「保留 7 天」= 今天 + 前 6 天

    removed = 0
    if OUTBOX_DIR.exists():
        for f in OUTBOX_DIR.rglob("*"):
            if not f.is_file():
                continue
            m = _DATE_IN_NAME.search(f.name)
            if not m:
                continue
            try:
                if dt.date.fromisoformat(m.group(1)) < cutoff:
                    f.unlink()
                    removed += 1
            except ValueError:
                continue
        # 清掉旧版留下的空目录（pending/、sent/），由深到浅
        for d in sorted((p for p in OUTBOX_DIR.rglob("*") if p.is_dir()),
                        key=lambda p: len(p.parts), reverse=True):
            try:
                if not any(d.iterdir()):
                    d.rmdir()
            except OSError:
                pass

    state = load_state()
    notified = state.get("notified", {})
    stale = [k for k, v in notified.items()
             if isinstance(v, dict) and v.get("triggerDate")
             and _safe_date(v["triggerDate"]) and _safe_date(v["triggerDate"]) < cutoff]
    for k in stale:
        notified.pop(k, None)
    save_state(state)
    log(f"[prune] 保留 {days} 天：删除文件 {removed} 个，清理已提醒记录 {len(stale)} 条")
    return 0


def _safe_date(value: str):
    try:
        return dt.date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def cmd_fetch(cfg, args) -> int:
    events, metas, degraded = collect(cfg, getattr(args, "game", None),
                                      full=getattr(args, "full", False))
    for gid, m in metas.items():
        s = m.get("stats", {})
        eph = s.get("ephemeral", 0)
        log(f"[{gid}] {m['name']} ← {m['provider']}：归档 {s.get('archived', 0)} 条"
            f"（上游 {s.get('total', 0)}，本次构建 {s.get('ok', 0)}，常驻 {s.get('permanent', 0)}，"
            f"跳过历史 {s.get('skippedHistory', 0)}，新增 {s.get('added', 0)}、更新 {s.get('updated', 0)}"
            + (f"，备份源临时补位 {eph}" if eph else "") + f"），版本 {m['version']}")
    return 1 if degraded else 0


def cmd_list(cfg, args) -> int:
    events, metas, degraded = collect(cfg, getattr(args, "game", None))
    for gid, m in metas.items():
        log(f"\n# {m['name']} · 数据源 {m['provider']} · 版本 {m['version']}\n")
        log("| 事件 | 开始 | 结束 | 分类 | 状态 |")
        log("| --- | --- | --- | --- | --- |")
        for e in sorted([x for x in events if x["gameId"] == gid], key=lambda x: x["startDate"]):
            log(f"| {e['title']} | {e['start']} | {e['end'] or '常驻'} "
                f"| {e['category'] or '-'} | {e['status'] or '-'} |")
    return 1 if degraded else 0


def cmd_providers(cfg, args) -> int:
    log("| providerId | gameId | 说明 | 已启用于 |")
    log("| --- | --- | --- | --- |")
    games = cfg.get("games") or {}
    for row in provider_registry.registry_rows():
        used = [g for g, gc in games.items()
                if row["providerId"] in (gc.get("providers") or []) and gc.get("enabled", True)]
        log(f"| {row['providerId']} | {row['gameId']} | {row['displayName']} | {', '.join(used) or '-'} |")
    return 0


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:  # noqa: BLE001
        pass
    p = argparse.ArgumentParser(description="ORIGINIUM CALENDAR 活动日历提醒器（通用）")
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("run", "fetch", "list", "plan", "prune", "providers"):
        s = sub.add_parser(name)
        if name != "providers":
            s.add_argument("--today", help="覆盖“今天”，YYYY-MM-DD")
        if name in ("run", "fetch", "list", "plan"):
            s.add_argument("--game", help="只处理指定 gameId")
        if name in ("run", "fetch", "plan"):
            s.add_argument("--full", action="store_true",
                           help="忽略增量窗口，强制全量重建归档条目")
        if name in ("run", "plan"):
            s.add_argument("--dry-run", action="store_true")
    args = p.parse_args()
    cfg = load_config()
    try:
        if args.cmd == "plan":
            return cmd_run(cfg, argparse.Namespace(today=getattr(args, "today", None),
                                                   game=getattr(args, "game", None), dry_run=True,
                                                   full=getattr(args, "full", False)))
        handlers = {"run": cmd_run, "fetch": cmd_fetch, "list": cmd_list,
                    "prune": cmd_prune, "providers": cmd_providers}
        return handlers[args.cmd](cfg, args)
    except Exception as exc:  # noqa: BLE001
        log(f"[fatal] {exc}")
        return 2


if __name__ == "__main__":
    sys.exit(main())
