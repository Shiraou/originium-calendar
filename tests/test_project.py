from __future__ import annotations

import datetime as dt
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import calendar_reminder as reminders
import build_timeline as builder
from providers.endfield_efcal import EndfieldEfCalProvider


class ReminderTests(unittest.TestCase):
    def test_active_window_uses_configured_grace_period(self):
        today = dt.date(2026, 12, 20)
        events = [
            {"title": "old", "endDate": "2026-12-16"},
            {"title": "edge", "endDate": "2026-12-17"},
            {"title": "ongoing", "endDate": ""},
        ]
        self.assertEqual(
            [e["title"] for e in reminders.active_window(events, today, {"late_window_days": 3})],
            ["edge", "ongoing"],
        )

    def test_archive_merge_keeps_history_and_updates_matching_key(self):
        archived = [{"provider": "p", "eventId": "old", "title": "Old"}]
        fresh = [
            {"provider": "p", "eventId": "old", "title": "Updated"},
            {"provider": "p", "eventId": "new", "title": "New"},
        ]
        merged, added, updated = reminders.merge_archive(archived, fresh)
        self.assertEqual(len(merged), 2)
        self.assertEqual((added, updated), (1, 1))

    def test_atomic_write_leaves_complete_file_and_no_temp(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "state" / "snapshot.json"
            reminders.atomic_write_text(target, "{\"ok\": true}\n")
            self.assertEqual(json.loads(target.read_text(encoding="utf-8")), {"ok": True})
            self.assertFalse(target.with_name(target.name + ".tmp").exists())

    def test_full_refresh_with_backup_source_keeps_archive_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp) / "cache"
            cache_dir.mkdir()
            cache_file = cache_dir / "g.json"
            cache_file.write_text(json.dumps({
                "fetchedAt": "2026-12-20T00:00:00+08:00", "version": "-",
                "stats": {}, "events": [{"provider": "p", "eventId": "old", "title": "keep"}],
            }), encoding="utf-8")
            cfg = {"timezone_offset_hours": 8,
                   "games": {"g": {"displayName": "G", "enabled": True, "providers": ["p", "bak"]}},
                   "providers": {}}
            backup = reminders.ProviderResult(
                [{"provider": "bak", "eventId": "b1", "title": "backup"}],
                source_label="bak", stats={})
            with mock.patch.object(reminders, "CACHE_DIR", cache_dir), \
                 mock.patch.object(reminders, "fetch_game", return_value=backup), \
                 mock.patch.object(reminders, "today_in_tz", return_value=dt.date(2026, 12, 20)):
                events, _, _ = reminders.collect(cfg, full=True)
            saved = json.loads(cache_file.read_text(encoding="utf-8"))
            self.assertEqual([e["eventId"] for e in saved["events"]], ["old"])
            self.assertEqual([e["eventId"] for e in events], ["b1"])

    def test_dry_run_does_not_persist_cache_or_state(self):
        cfg = {"timezone_offset_hours": 8, "games": {}, "providers": {}}
        args = type("Args", (), {"today": "2026-12-20", "game": None, "full": False, "dry_run": True})()
        with mock.patch.object(reminders, "collect", return_value=([], {}, [])) as collect, \
             mock.patch.object(reminders, "active_window", return_value=[]), \
             mock.patch.object(reminders, "load_state", return_value={"notified": {}, "fingerprints": {}}), \
             mock.patch.object(reminders, "save_state") as save_state, \
             mock.patch.object(reminders, "dispatch") as dispatch:
            self.assertEqual(reminders.cmd_run(cfg, args), 0)
        self.assertFalse(collect.call_args.kwargs["persist_cache"])
        save_state.assert_not_called()
        dispatch.assert_not_called()


class TimelineBuildTests(unittest.TestCase):
    def test_payload_skips_disabled_games_and_normalizes_update_time(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "cache").mkdir()
            (root / "config.json").write_text(json.dumps({
                "timezone_offset_hours": 8,
                "games": {"on": {"displayName": "启用", "enabled": True}, "off": {"enabled": False}},
            }), encoding="utf-8")
            (root / "cache" / "on.json").write_text(json.dumps({
                "fetchedAt": "2026-12-20T00:30:00+00:00",
                "events": [{"eventId": "1", "title": "测试", "start": "2026-12-20 12:00", "provider": "p"}],
            }), encoding="utf-8")
            with mock.patch.object(builder, "CONFIG_FILE", root / "config.json"), \
                 mock.patch.object(builder, "CACHE_DIR", root / "cache"):
                payload = builder.build_payload()
            self.assertEqual([g["id"] for g in payload["games"]], ["on"])
            self.assertEqual(payload["updatedAt"], "2026-12-20 08:30")
            self.assertEqual(payload["timezoneOffsetHours"], 8)

    def test_payload_keeps_structured_parent_hint(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "cache").mkdir()
            (root / "config.json").write_text(json.dumps({
                "timezone_offset_hours": 8,
                "games": {"on": {"displayName": "启用", "enabled": True}},
            }), encoding="utf-8")
            (root / "cache" / "on.json").write_text(json.dumps({
                "fetchedAt": "2026-12-20T00:30:00+00:00",
                "events": [{
                    "eventId": "1", "title": "「密境行者」活动内容更新",
                    "start": "2026-12-20 04:00", "end": "2026-12-20 04:00",
                    "category": "update", "parent": "「密境行者」新空间组「六方巧境」",
                    "note": "「密境行者」新空间组「六方巧境」 的内容更新", "provider": "p",
                }],
            }), encoding="utf-8")
            with mock.patch.object(builder, "CONFIG_FILE", root / "config.json"), \
                 mock.patch.object(builder, "CACHE_DIR", root / "cache"):
                payload = builder.build_payload()
            self.assertEqual(payload["events"][0]["parent"], "「密境行者」新空间组「六方巧境」")
            self.assertEqual(payload["events"][0]["category"], "update")

    def test_endfield_overlay_update_carries_parent_title(self):
        raw = {
            "success": True, "apiVersion": "1", "source": {"mode": "origin"},
            "data": {"events": [
                {"id": "p1", "title": "「密境行者」新空间组「六方巧境」",
                 "start": "2025-08-19T12:00:00+08:00", "permanent": True, "category": "permanent"},
                {"id": "u1", "title": "「密境行者」活动内容更新",
                 "start": "2025-08-19T04:00:00+08:00", "permanent": False,
                 "category": "update", "overlayFor": "p1"},
            ]},
        }
        with mock.patch("providers.endfield_efcal.http_get", return_value=raw):
            result = EndfieldEfCalProvider().fetch({"timezone_offset_hours": 8}, {}, {})
        child = next(e for e in result.events if e["eventId"].endswith(":u1"))
        self.assertEqual(child["parent"], "「密境行者」新空间组「六方巧境」")
        self.assertIn("「密境行者」新空间组「六方巧境」 的内容更新", child["note"])

    def test_endfield_note_prefers_description(self):
        raw = {
            "success": True, "apiVersion": "1", "source": {"mode": "origin"},
            "data": {"events": [{
                "id": "u1", "title": "「百趣演武」内容更新", "category": "update",
                "start": "2025-08-19T04:00:00+08:00", "permanent": False, "milestone": True,
                "description": "新内容节点的说明。",
                "sourceNote": "官方版本内容说明 https://example.com/a",
            }]},
        }
        with mock.patch("providers.endfield_efcal.http_get", return_value=raw):
            result = EndfieldEfCalProvider().fetch({"timezone_offset_hours": 8}, {}, {})
        self.assertEqual(result.events[0]["note"], "新内容节点的说明。")

    def test_render_is_self_contained(self):
        payload = {"timezoneOffsetHours": 8, "events": [], "games": [], "sources": [], "generatedAt": "now"}
        html = builder.render(payload)
        self.assertIn("const DATA = {", html)
        self.assertIn("const GAME_TZ_OFFSET_HOURS", html)
        self.assertIn(".g-row.g-item:focus-visible", html)
        self.assertNotIn("<!-- CAL_SCRIPT -->", html)
        self.assertNotIn("<!-- CAL_STYLES -->", html)

    def test_permanent_entries_use_activity_type_and_keep_source_label(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "cache").mkdir()
            (root / "config.json").write_text(json.dumps({
                "timezone_offset_hours": 8,
                "games": {"on": {"displayName": "启用", "enabled": True}},
            }), encoding="utf-8")
            (root / "cache" / "on.json").write_text(json.dumps({
                "events": [
                    {"eventId": "a", "title": "「唤醒签到」新手活动", "start": "2026-01-01 12:00",
                     "end": "", "category": "activity", "permanent": True},
                    {"eventId": "b", "title": "「启程寻访」", "start": "2026-01-01 12:00",
                     "end": "", "category": "operator", "permanent": True},
                    {"eventId": "c", "title": "常驻活动更新", "start": "2026-01-01 12:00",
                     "end": "", "category": "update"},
                    {"eventId": "d", "title": "限时签到", "start": "2026-12-20 12:00",
                     "end": "2026-12-27 12:00", "category": "activity"},
                ],
            }), encoding="utf-8")
            with mock.patch.object(builder, "CONFIG_FILE", root / "config.json"), \
                 mock.patch.object(builder, "CACHE_DIR", root / "cache"):
                events = builder.build_payload()["events"]
            self.assertEqual([e["catLabel"] for e in events], ["活动", "活动", "活动", "签到"])
            self.assertEqual(events[0]["sourceCatLabel"], "签到")
            self.assertEqual(events[1]["sourceCatLabel"], "寻访")

    def test_season_membership_uses_activity_semantics(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "cache").mkdir()
            (root / "config.json").write_text(json.dumps({
                "timezone_offset_hours": 8,
                "games": {"on": {"displayName": "启用", "enabled": True}},
            }), encoding="utf-8")
            (root / "cache" / "on.json").write_text(json.dumps({
                "events": [
                    {"eventId": "bow", "title": "「挽弓试炼」挑战活动", "category": "permanent",
                     "start": "2026-09-09 12:00:00", "end": "2026-10-15 06:00:00"},
                    {"eventId": "firework", "title": "「烟火生缘」趣味活动", "category": "permanent",
                     "start": "2026-10-15 12:00:00", "end": "2026-11-25 06:00:00"},
                    {"eventId": "forest", "title": "「影拓丰碑」新系列「深林呓语」", "category": "permanent",
                     "start": "2026-10-22 12:00:00", "end": "", "permanent": True},
                    {"eventId": "tyrant", "title": "「影拓丰碑」新系列「暴君武装」", "category": "permanent",
                     "start": "2026-12-02 12:00:00", "end": "", "permanent": True},
                    {"eventId": "echo", "title": "「战争回响」游离赛季", "category": "permanent",
                     "start": "2026-11-25 12:00:00", "end": "2026-12-16 11:59:00"},
                ],
            }), encoding="utf-8")
            with mock.patch.object(builder, "CONFIG_FILE", root / "config.json"), \
                 mock.patch.object(builder, "CACHE_DIR", root / "cache"):
                events = builder.build_payload()["events"]
            self.assertEqual([e["catLabel"] for e in events], ["活动", "活动", "赛季", "赛季", "赛季"])

    def test_season_keywords_exclude_activity_semantics_and_update_wins(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "cache").mkdir()
            (root / "config.json").write_text(json.dumps({
                "timezone_offset_hours": 8,
                "games": {"on": {"displayName": "启用", "enabled": True}},
            }), encoding="utf-8")
            (root / "cache" / "on.json").write_text(json.dumps({
                "events": [
                    {"eventId": "hash", "title": "活动#1", "category": "activity",
                     "start": "2026-01-01 12:00:00", "end": "2026-01-08 12:00:00"},
                    {"eventId": "guard", "title": "「卫戍协议」限时活动", "category": "activity",
                     "start": "2026-01-01 12:00:00", "end": "2026-01-20 12:00:00"},
                    {"eventId": "crisis", "title": "「危机合约」限时活动", "category": "limited",
                     "start": "2026-01-01 12:00:00", "end": "2026-01-15 12:00:00"},
                    {"eventId": "update", "title": "「危机合约」内容更新", "category": "update",
                     "start": "2026-01-02 12:00:00", "end": "2026-01-02 12:00:00"},
                    {"eventId": "open", "title": "「危机合约」常驻玩法", "category": "permanent",
                     "start": "2026-01-01 12:00:00", "end": "2027-01-01 12:00:00"},
                    {"eventId": "challenge", "title": "「挽弓试炼」挑战活动", "category": "permanent",
                     "start": "2026-01-01 12:00:00", "end": "2026-01-15 12:00:00"},
                ],
            }), encoding="utf-8")
            with mock.patch.object(builder, "CONFIG_FILE", root / "config.json"), \
                 mock.patch.object(builder, "CACHE_DIR", root / "cache"):
                events = builder.build_payload()["events"]
            self.assertEqual([e["catLabel"] for e in events],
                             ["赛季", "赛季", "赛季", "更新", "赛季", "活动"])


class TimePolicyTests(unittest.TestCase):
    def test_biligame_date_only_uses_0600_and_0400(self):
        from providers.arknights_biligame import ArknightsBiligameProvider
        p = ArknightsBiligameProvider()
        p._offset = 8
        ev = p._base_event({"idx": "999", "values": ["测试活动", 2026, 12, 1, 2026, 12, 15]}, {})
        self.assertEqual(ev["start"], "2026-12-01 06:00:00")
        self.assertEqual(ev["end"], "2026-12-15 04:00:00")
        # 同日开始/结束：结束顺延到次日 04:00，避免 end <= start
        ev2 = p._base_event({"idx": "1000", "values": ["同日活动", 2026, 12, 1, 2026, 12, 1]}, {})
        self.assertEqual(ev2["start"], "2026-12-01 06:00:00")
        self.assertEqual(ev2["end"], "2026-12-02 04:00:00")

    def test_hypergryph_date_only_range_uses_0600_and_0400(self):
        from providers.arknights_hypergryph import ArknightsHypergryphProvider
        pub = dt.datetime(2026, 11, 20, 12, 0)
        a, b = ArknightsHypergryphProvider._parse_range("12月1日 - 12月15日", pub)
        self.assertEqual((a.hour, a.minute), (6, 0))
        self.assertEqual((b.hour, b.minute), (4, 0))
        # 文本带精确时分时保持原值
        a2, b2 = ArknightsHypergryphProvider._parse_range("12月1日 12:00 - 12月15日 03:59", pub)
        self.assertEqual((a2.hour, a2.minute, b2.hour, b2.minute), (12, 0, 3, 59))


class EndfieldMissingEndTests(unittest.TestCase):
    def _fetch(self, raw_events, pcfg=None):
        raw = {"success": True, "apiVersion": "1", "source": {"mode": "origin"},
               "data": {"events": raw_events}}
        with mock.patch("providers.endfield_efcal.http_get", return_value=raw):
            return EndfieldEfCalProvider().fetch({"timezone_offset_hours": 8}, pcfg or {}, {})

    def test_only_start_with_permanent_label_is_permanent(self):
        res = self._fetch([{
            "id": "secret-realm-painting", "title": "「密境行者」新空间组「画外遗光」",
            "category": "permanent", "start": "2026-11-12T12:00:00+08:00", "end": None,
            "permanent": False, "endLabel": "常驻开放",
            "description": "新空间组于 11 月 12 日 12:00 起常驻开放。",
        }])
        ev = res.events[0]
        self.assertTrue(ev["permanent"])
        self.assertEqual(ev["end"], "")
        self.assertEqual(res.stats.get("permanentByLabel"), 1)

    def test_only_start_with_relative_end_rolls_thirty_days(self):
        tz = dt.timezone(dt.timedelta(hours=8))
        before = (dt.datetime.now(tz) + dt.timedelta(days=30)).replace(tzinfo=None)
        desc = "六星概率提升为甜美交易（长柄武器）。其余可出现的六星为扶摇、骁勇、J.E.T.、爆破单元、楔子、昔日精品。"
        res = self._fetch([{
            "id": "mushroom-pool-sweet-deal", "title": "「恣游申领」", "category": "arsenal",
            "start": "2026-11-25T04:00:00+00:00", "end": None, "permanent": False,
            "endLabel": "「锻砧、行囊与蜜糖」之后第 2 个特许寻访结束时",
            "description": desc,
            "sourceNote": "官方版本内容说明第 1 张。结束时间为「锻砧、行囊与蜜糖」之后第 2 个特许寻访结束时。",
        }], {"missing_end_rolling_days": 30})
        after = (dt.datetime.now(tz) + dt.timedelta(days=30)).replace(tzinfo=None)
        ev = res.events[0]
        self.assertFalse(ev["permanent"])
        self.assertNotIn("observe", ev)
        self.assertEqual(ev["category"], "arsenal")
        end = dt.datetime.strptime(ev["end"], "%Y-%m-%d %H:%M:%S")
        self.assertGreaterEqual(end, before.replace(second=0, microsecond=0) - dt.timedelta(minutes=1))
        self.assertLessEqual(end, after + dt.timedelta(minutes=1))
        self.assertEqual(res.stats.get("rollingEnd"), 1)
        # 详细介绍取 description，不写「结束时间待定…」占位说明
        self.assertEqual(ev["note"], desc)
        self.assertNotIn("结束时间待定", ev["note"])

    def test_default_rolling_days_is_thirty(self):
        import providers.endfield_efcal as ef
        self.assertEqual(ef.DEFAULT_ROLLING_END_DAYS, 30)

    def test_milestone_only_start_stays_point_event(self):
        res = self._fetch([{
            "id": "u1", "title": "「百趣演武」内容更新", "category": "update",
            "start": "2026-11-11T04:00:00+08:00", "end": None,
            "permanent": False, "milestone": True,
        }])
        ev = res.events[0]
        self.assertEqual(ev["start"], ev["end"])
        self.assertEqual(ev.get("observe"), ["start"])
        self.assertFalse(ev["permanent"])
        self.assertEqual(res.stats.get("rollingEnd"), 0)

    def test_point_season_titles_are_season_category(self):
        cases = [
            ("「挽弓试炼」挑战活动", "permanent", False, "2026-09-09T12:00:00+08:00",
             "2026-10-15T06:00:00+08:00", "permanent"),
            ("「烟火生缘」趣味活动", "permanent", False, "2026-10-15T12:00:00+08:00",
             "2026-11-25T06:00:00+08:00", "permanent"),
            ("「影拓丰碑」新系列「深林呓语」", "permanent", True, "2026-10-22T12:00:00+08:00",
             None, "permanent"),
            ("「影拓丰碑」新系列「暴君武装」", "permanent", True, "2026-12-02T12:00:00+08:00",
             None, "permanent"),
            ("「战争回响」游离赛季", "permanent", False, "2026-11-25T12:00:00+08:00",
             None, "permanent"),
            ("「战争回响」警觉赛季", "permanent", False, "2026-12-16T12:00:00+08:00",
             None, "permanent"),
            ("「战争回响」新赛季「追忆赛季」", "permanent", True, "2026-07-16T12:00:00+08:00",
             None, "season"),
        ]
        res = self._fetch([{
            "id": f"case-{i}", "title": title, "category": category,
            "start": start, "end": end, "permanent": permanent,
        } for i, (title, category, permanent, start, end, _) in enumerate(cases)])
        self.assertEqual([e["category"] for e in res.events], [c[5] for c in cases])


class ArknightsIntroTests(unittest.TestCase):
    SAMPLE = (
        "{{ActInfo|2026|12|16|2026|12|26|2026|12|30|活动名称=未许之地复刻|n=0}}\n"
        "== 活动简介 ==\n"
        "<div style=\"background:#eee;padding:15px;\">\n"
        "'''详细公告见：'''[[【活动预告】SideStory「未许之地」复刻即将开启]]<br><br>\n"
        "<p><strong>活动时间：</strong>12月16日 04:00 - 12月30日 03:59</p>"
        "<p><strong>解锁条件：</strong>通关主线1-10</p>"
        "<p><strong>活动关卡开启时间：</strong></p>"
        "<p><strong>◆「天空生活展会」&amp;「逃离哥伦比亚」：</strong>12月16日 04:00 - 12月26日 03:59<br><br></p>\n"
        "</div>\n"
        "== 活动关卡 ==\n"
        "=== 材料掉率 ===\n"
    )

    def test_extract_intro_from_activity_summary_section(self):
        from providers.arknights_biligame import ArknightsBiligameProvider
        intro = ArknightsBiligameProvider._extract_intro(self.SAMPLE)
        self.assertIn("详细公告见：【活动预告】SideStory「未许之地」复刻即将开启", intro)
        self.assertIn("活动时间：12月16日 04:00 - 12月30日 03:59", intro)
        self.assertIn("◆「天空生活展会」&「逃离哥伦比亚」：12月16日 04:00 - 12月26日 03:59", intro)
        self.assertNotIn("材料掉率", intro)
        self.assertNotIn("<", intro)

    def test_apply_uses_intro_as_main_note_not_debug_meta(self):
        from providers.arknights_biligame import ArknightsBiligameProvider
        p = ArknightsBiligameProvider()
        p._offset = 8
        rec = {"idx": "460", "values": ["SideStory「未许之地」·复刻", 2026, 12, 16, 2026, 12, 30]}
        base = p._base_event(rec, {})
        events_by_idx = {"460": [base]}
        intro = "详细公告见：测试\n活动关卡开启时间：◆「A」&「B」：12月16日 04:00 - 12月26日 03:59"
        p._apply(rec, base, "未许之地复刻", None, [], events_by_idx, intro=intro)
        main = events_by_idx["460"][0]
        self.assertEqual(main["note"], intro)

    def test_exchange_window_is_an_update_with_end_reminder(self):
        from providers.arknights_biligame import ArknightsBiligameProvider
        p = ArknightsBiligameProvider()
        p._offset = 8
        rec = {"idx": "434", "values": ["SideStory「墟」·复刻", 2026, 8, 22, 2026, 9, 5]}
        base = p._base_event(rec, {})
        windows = {}
        info = {"start": rec["start"], "stage_end": rec["end"] - dt.timedelta(days=4),
                "exchange_end": rec["end"]}
        p._apply(rec, base, "墟复刻", info, [], windows)
        main, shop = windows["434"]
        self.assertEqual(shop["category"], "update")
        self.assertEqual(shop["parent"], main["title"])
        self.assertEqual(shop["start"], main["start"])
        self.assertGreater(shop["end"], main["end"])
        self.assertEqual(shop["observe"], ["end"])

    def test_page_candidates_cover_rerun_and_old_style_titles(self):
        from providers.arknights_biligame import ArknightsBiligameProvider
        cands = ArknightsBiligameProvider._page_candidates("SideStory「未许之地」·复刻")
        self.assertIn("未许之地复刻", cands)
        old = ArknightsBiligameProvider._page_candidates("SideStory 骑兵与猎人")
        self.assertIn("SideStory「骑兵与猎人」", old)
        self.assertIn("骑兵与猎人", old)


class NoteCleanTests(unittest.TestCase):
    def test_clean_note_preserves_lines_and_strips_urls(self):
        raw = "详细公告见：【活动预告】测试\n活动时间：12月16日 04:00 - 12月30日 03:59\n公告：https://example.com/x"
        self.assertEqual(builder.clean_note(raw),
                         "详细公告见：【活动预告】测试\n活动时间：12月16日 04:00 - 12月30日 03:59")


if __name__ == "__main__":
    unittest.main()
