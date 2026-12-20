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

    def test_render_is_self_contained(self):
        payload = {"timezoneOffsetHours": 8, "events": [], "games": [], "sources": [], "generatedAt": "now"}
        html = builder.render(payload)
        self.assertIn("const DATA = {", html)
        self.assertIn("const GAME_TZ_OFFSET_HOURS", html)
        self.assertIn(".g-row.g-item:focus-visible", html)
        self.assertNotIn("<!-- CAL_SCRIPT -->", html)
        self.assertNotIn("<!-- CAL_STYLES -->", html)


if __name__ == "__main__":
    unittest.main()
