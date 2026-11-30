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

## Install (development)

Link the folder into the Stream Deck plugin directory and restart Stream Deck:

```powershell
New-Item -ItemType Junction -Path "$env:APPDATA\Elgato\StreamDeck\Plugins\com.majo.loxone.sdPlugin" -Target "<repo>\stream-deck\com.majo.loxone.sdPlugin"
```

After code changes, restart the Stream Deck app.

## Security notes

Stream Deck stores plugin settings (including the password and token) unencrypted in its
profile/settings files. Use restricted users on both Loxone and Home Assistant.
