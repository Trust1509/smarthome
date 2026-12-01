# Stream Deck – Loxone command plugin

A small, dependency-free Stream Deck plugin (SDK 2, Node.js 24) that sends commands
to a Loxone Miniserver and can show a live status on the key.

## Why a custom plugin

Generic HTTP plugins from the Marketplace did not fit:

- Some send their request whenever a key **appears** (to refresh the title), so simply
  switching pages toggled lights and music.
- Older HTML-based plugins never reached the Miniserver from Stream Deck 8.

This plugin sends a command **only on key release** – never on page changes.

## What it does

| Part | Behaviour |
|------|-----------|
| Command | On key release: `GET http://<miniserver>/jdev/sps/io/<command>` with Basic auth, e.g. `<light-controller-uuid>/plus` (next mood) or `<audio-zone-uuid>/play`. Shows ✔ on success, ⚠ otherwise (reason in the plugin log, never the password). |
| Status (optional) | While the key is visible, polls a Home Assistant entity every 2 s (`haEntity`, optional `haAttribute`) and maps the value to a title and icon via `statusMap`. Read-only. |

Why status comes from Home Assistant: the Miniserver does not expose control states
(e.g. the active light mood) via its HTTP API and throttles frequent requests (HTTP 429).
Home Assistant's Loxone integration already holds these states live.

## Settings

**Global (entered once in the Property Inspector, shared by all keys):**

- Miniserver address, user, password – use a dedicated Loxone user that may only control
  the rooms you need. It also needs the permission *Website/Apps*, otherwise every request
  returns 401.
- Home Assistant URL and long-lived access token – only needed for status display; a
  non-admin HA user is sufficient.

**Per key:**

- `command` – appended to `/jdev/sps/io/` (editable in the Property Inspector)
- `haEntity`, `haAttribute`, `statusMap` – optional status display, e.g.

```json
{
  "haEntity": "light.<your_light_controller>",
  "haAttribute": "selected_scene",
  "statusMap": {
    "Viel Licht": { "title": "Bright", "icon": "C:/path/to/bright.svg" },
    "Aus":        { "title": "Off",    "icon": "C:/path/to/off.svg" },
    "*":          { "title": "{v}" }
  }
}
```

`*` is the fallback; `{v}` is replaced by the raw value. Icons are local SVG/PNG files.

## Claude agent keys

A second action, **Claude-Agent**, shows the Claude Code sessions you starred in the
Claude desktop app (Windows) and opens one on key release via
`claude://code/continue?session=<id>`. Sessions are ordered by creation time; the
`slot` setting picks one (empty = by key position).

| State | Colour | Meaning |
|-------|--------|---------|
| Frage | orange | The session asked you a question (`AskUserQuestion`) that is still unanswered – shown even if you already looked at the session. |
| wartet | orange | The turn finished and you have not looked at the session since. |
| arbeitet | green | A turn started by your last message is running. |
| ruht | grey | Finished and already seen. |

With the setting `"mode": "summary"` a key becomes a summary key: it shows how many
starred sessions wait (or work), and opens the one with an open question first,
otherwise the longest-waiting one.

Sources (read-only, undocumented internal formats that may change with app updates):

- `%APPDATA%\Claude\claude-code-sessions\*\*\local_*.json` – starred flag, title and
  turn/focus timestamps.
- `~\.claude\projects\*\<cliSessionId>.jsonl` – only the last 256 KB are read to detect an
  unanswered question; transcripts can be hundreds of MB. The result is cached until the
  file changes.

Questions asked as plain text at the end of a reply are not detected as *Frage*; they show
as *wartet* until you look at the session.

## Install (development)

Link the folder into the Stream Deck plugin directory and restart Stream Deck:

```powershell
New-Item -ItemType Junction -Path "$env:APPDATA\Elgato\StreamDeck\Plugins\com.majo.loxone.sdPlugin" -Target "<repo>\stream-deck\com.majo.loxone.sdPlugin"
```

After code changes, restart the Stream Deck app.

## Security notes

Stream Deck stores plugin settings (including the password and token) unencrypted in its
profile/settings files. Use restricted users on both Loxone and Home Assistant.
