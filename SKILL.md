---
name: originium-calendar
description: ORIGINIUM CALENDAR: fetch game event calendars, produce deduplicated reminders, and build an offline timeline page.
---

# ORIGINIUM CALENDAR

This local project manages event calendars for Arknights and Arknights Endfield. For repository setup and development, follow [README.md](README.md). For reminder state, local configuration, dry runs, and operations, see [docs/operations.md](docs/operations.md). Provider-specific collection rules are in [references/](references/).

## Local data boundary

The user-specific config.json, data/cache, data/state and data/outbox stay local and are excluded from Git. Preserve reminder state when moving or upgrading this project. A normal run writes outbox files and updates deduplication state. Use run --dry-run to inspect results without writing reminder output or state.

The timeline builder reads cached snapshots and writes the standalone web/originium-calendar.html artifact. It does not fetch events or send reminders.

## Commands

Run from the project root with Python 3.10 or newer.

```powershell
python scripts/calendar_reminder.py providers
python scripts/calendar_reminder.py run --dry-run
python scripts/calendar_reminder.py fetch
python scripts/build_timeline.py
```
