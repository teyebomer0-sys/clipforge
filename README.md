# ClipForge — Zero-Dependency Live-to-Shorts Clip Factory

Watches Twitch/YouTube live streams 24/7 → catches chat-velocity spikes → cuts raw
clips → edits them AI-trend-style → QA-checks → approval queue → publishes everywhere.
Runs entirely on your machine with a **$0 stack**: free-tier AI APIs, local ffmpeg,
Windows Task Scheduler, anonymous Twitch IRC — **zero npm dependencies** (Node built-ins only).

**Why ClipForge?** SaaS clippers charge per clip and upload your streams to their
servers. ClipForge runs locally, costs nothing to operate, and respects copyright
by design: clips only auto-publish when permission is granted, otherwise they wait
in a human approval queue (or are dropped).

## Architecture — two engines

```
MOTOR 1 — 7/24 WATCHER (bin/daemon.js)
  discovery.js → live channel list (Twitch Helix top lists + YouTube Live search)
  irc.js       → anonymous Twitch IRC chat (no key needed)
  metrics.js   → L0: z-score velocity spikes (10s window vs 5m baseline)
  scorer.js    → L1: score >= 70 → SQLite queue candidate

MOTOR 2 — BATCH 3x/DAY (14:00 / 19:00 / 00:00)
  clipper.js   → raw clip via HLS / yt-dlp / Helix chain
  editor.js    → L2: AI plan (Groq free) → trend-mode ffmpeg filtergraphs
                (beat captions / punch-in / lost-camera / deep-voice / meme-cut)
                rendered 1080x1920 vertical
  qa.js        → QA (Gemini vision when available, else mechanical checks)
  publish.js   → permission gate: granted → publish | unknown → approval queue | denied → drop
  report.js    → logs + feedback loop (views feed back into scoring)

PANEL (http://127.0.0.1:7311) — approval queue · candidates · feedback · recent events
```

**Copyright gate:** `permission: granted | unknown | denied`
- `granted` → auto-publish
- `unknown` → hold in approval queue (manual approve in panel)
- `denied` → no clip, silently skipped

## Quick start

```powershell
# 1) No dependencies — only Node >= 22 (uses built-in node:sqlite)
node -v    # tested on v24

# 2) ffmpeg — bring your own build and point config at it

# 3) Keys (optional — everything has a fallback!)
copy .env.example .env    # fill the keys you have

# 4) Self-test
npm run selftest          # 30 checks
```

## Layout

- `bin/` — entry points: daemon (watcher), batch, panel, discover, feedback, schedule
- `src/lib/` — discovery, IRC, metrics, scorer, clipper, editor, QA, publish, queue, quota, speech, report
- `config/settings.json` — channels, thresholds, schedules
- `test/selftest.js` — dependency-free self-test

## Status

Actively developed with one deep improvement per day. Research data (UI catalogs,
design references) lives outside this repo by design — this repo is code only.

## License

MIT
