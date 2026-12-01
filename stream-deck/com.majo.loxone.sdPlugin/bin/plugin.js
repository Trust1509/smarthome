// Loxone-Befehl – Stream Deck Plugin (SDK 2, Node 24, ohne Abhängigkeiten).
//
// Schalten: NUR beim Loslassen einer Taste wird ein Befehl geschickt:
//   GET http://<host>/jdev/sps/io/<command>   (Basic-Anmeldung)
// Anzeigen (optional): solange die Taste sichtbar ist, wird alle 2 s ein
// Status aus Home Assistant gelesen (haEntity, optional haAttribute) – lesend,
// schaltet nie. "statusMap" (JSON) bildet den Wert auf Titel und Symbol ab:
//   { "Viel Licht": { "title": "Viel Licht", "icon": "C:/…/x.svg" }, "*": { … } }
// Miniserver (host/user/password) und HA (haUrl/haToken) liegen in den
// globalen Plugin-Einstellungen.
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

const PORT = arg("-port");
const UUID = arg("-pluginUUID");
const REGISTER = arg("-registerEvent");
const POLL_MS = 2000;

let global = {};
const visible = new Map(); // context -> { settings, last, logged }
const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
const send = (obj) => ws.send(JSON.stringify(obj));
const log = (msg) => send({ event: "logMessage", payload: { message: `[loxone] ${msg}` } });

ws.addEventListener("open", () => {
  send({ event: REGISTER, uuid: UUID });
  send({ event: "getGlobalSettings", context: UUID });
});

ws.addEventListener("message", async (ev) => {
  let msg;
  try {
    msg = JSON.parse(ev.data);
  } catch {
    return;
  }
  const ctx = msg.context;
  const settings = msg.payload?.settings ?? {};
  if (msg.action === AGENT_ACTION) {
    handleAgent(msg, ctx, settings);
    return;
  }
  switch (msg.event) {
    case "didReceiveGlobalSettings":
      global = settings;
      for (const [c, e] of visible) {
        e.logged = false;
        e.last = undefined;
        pollOne(c);
      }
      break;
    case "willAppear":
      visible.set(ctx, { settings, last: undefined, logged: false });
      pollOne(ctx);
      break;
    case "willDisappear":
      visible.delete(ctx);
      break;
    case "didReceiveSettings":
      if (visible.has(ctx)) {
        visible.set(ctx, { settings, last: undefined, logged: false });
        pollOne(ctx);
      }
      break;
    case "keyUp":
      await runCommand(ctx, settings);
      pollOne(ctx);
      break;
  }
});

function target() {
  const host = String(global.host ?? "").trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (!host || !global.user) return null;
  const auth = Buffer.from(`${global.user}:${global.password ?? ""}`, "utf8").toString("base64");
  return { host, auth };
}

async function loxGet(t, ioPath) {
  const clean = String(ioPath).trim().replace(/^\/+/, "");
  const url = `http://${t.host}/jdev/sps/io/${clean.split("/").map(encodeURIComponent).join("/")}`;
  const res = await fetch(url, { headers: { Authorization: `Basic ${t.auth}` }, signal: AbortSignal.timeout(5000) });
  const text = await res.text();
  let code = String(res.status);
  let value;
  try {
    const ll = JSON.parse(text)?.LL;
    code = String(ll?.Code ?? code);
    value = ll?.value;
  } catch {
    /* keine JSON-Antwort */
  }
  return { ok: res.ok && code === "200", status: res.status, code, value };
}

async function runCommand(context, settings) {
  const command = String(settings.command ?? "").trim();
  const t = target();
  if (!command || !t) {
    log(`nicht konfiguriert (Befehl: ${command ? "ja" : "nein"}, Miniserver: ${t ? "ja" : "nein"})`);
    send({ event: "showAlert", context });
    return;
  }
  try {
    const r = await loxGet(t, command);
    if (r.ok) {
      send({ event: "showOk", context });
    } else {
      log(`Befehl ${command}: HTTP ${r.status}, Code ${r.code}`);
      send({ event: "showAlert", context });
    }
  } catch (err) {
    log(`Befehl ${command}: ${err?.name ?? "Fehler"} ${err?.message ?? ""}`);
    send({ event: "showAlert", context });
  }
}

const iconCache = new Map();
function iconData(file) {
  if (!file) return null;
  if (iconCache.has(file)) return iconCache.get(file);
  let data = null;
  try {
    const buf = fs.readFileSync(file);
    const ext = path.extname(file).toLowerCase();
    const mime = ext === ".svg" ? "image/svg+xml" : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : "image/png";
    data = `data:${mime};base64,${buf.toString("base64")}`;
  } catch {
    log(`Symbol nicht lesbar: ${path.basename(file)}`);
  }
  iconCache.set(file, data);
  return data;
}

function parseMap(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

// Status kommt aus Home Assistant (der Miniserver gibt Steuerungs-Status nicht
// per HTTP heraus und drosselt häufige Abfragen mit 429).
async function haValue(entity, attribute) {
  const base = String(global.haUrl ?? "").trim().replace(/\/+$/, "");
  const token = String(global.haToken ?? "").trim();
  if (!base || !token) return { ok: false, why: "HA nicht konfiguriert" };
  const res = await fetch(`${base}/api/states/${encodeURIComponent(entity)}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) return { ok: false, why: `HTTP ${res.status}` };
  const s = await res.json();
  const v = attribute ? s?.attributes?.[attribute] : s?.state;
  return { ok: true, value: v === undefined || v === null ? "" : v };
}

async function pollOne(context) {
  const entry = visible.get(context);
  const entity = String(entry?.settings?.haEntity ?? "").trim();
  if (!entry || !entity) return;
  const attribute = String(entry.settings.haAttribute ?? "").trim();
  try {
    const r = await haValue(entity, attribute);
    if (!entry.logged) {
      log(`Status ${entity}${attribute ? "." + attribute : ""}: ${r.ok ? "Wert " + JSON.stringify(r.value) : r.why}`);
      entry.logged = true;
    }
    if (!r.ok) return;
    const value = Array.isArray(r.value) ? r.value.join(", ") : String(r.value);
    if (value === entry.last) return;
    entry.last = value;
    const map = parseMap(entry.settings.statusMap);
    const hit = map[value] ?? map[String(Math.round(Number(value)))] ?? map["*"];
    if (!hit) return;
    if (hit.title !== undefined) send({ event: "setTitle", context, payload: { title: String(hit.title).replace("{v}", value), target: 0 } });
    const img = iconData(hit.icon);
    if (img) send({ event: "setImage", context, payload: { image: img, target: 0 } });
  } catch (err) {
    if (!entry.logged) {
      log(`Status ${entity}: ${err?.name ?? "Fehler"} ${err?.message ?? ""}`);
      entry.logged = true;
    }
  }
}

setInterval(() => {
  for (const ctx of visible.keys()) pollOne(ctx);
}, POLL_MS);

// ---- Claude-Agent-Tasten -------------------------------------------------
const agents = require("./agents.js");
const AGENT_ACTION = "com.majo.loxone.agent";
const agentKeys = new Map(); // context -> { slot, sig, session }

function slotOf(settings, payload) {
  const s = Number(settings.slot);
  if (Number.isInteger(s) && s > 0) return s;
  const c = payload?.coordinates;
  return c ? c.row * 4 + c.column + 1 : 1;
}

function handleAgent(msg, ctx, settings) {
  switch (msg.event) {
    case "willAppear":
    case "didReceiveSettings":
      agentKeys.set(ctx, {
        summary: settings.mode === "summary",
        slot: slotOf(settings, msg.payload),
        sig: "",
        session: null,
      });
      refreshAgents();
      break;
    case "willDisappear":
      agentKeys.delete(ctx);
      break;
    case "keyUp": {
      const k = agentKeys.get(ctx);
      log(`Agent-Taste ${k?.summary ? "Sammel" : "Platz " + (k?.slot ?? "?")}: ${k?.session ? k.session.title : "keine Sitzung"}`);
      if (k?.session) agents.openSession(k.session, log);
      else if (k?.summary) send({ event: "showOk", context: ctx });
      else send({ event: "showAlert", context: ctx });
      break;
    }
  }
}

function refreshAgents() {
  if (agentKeys.size === 0) return;
  let list = [];
  try {
    list = agents.listStarred();
  } catch (err) {
    log(`Agenten: ${err?.message ?? err}`);
  }
  const now = Date.now();
  const states = list.map((d) => agents.stateOf(d, now));
  // Wartend = offene Rückfrage oder ungesehenes Ergebnis; Rückfragen zuerst, dann die älteste.
  const rank = (s) => (s === "Frage" ? 0 : 1);
  const waiting = list
    .map((d, i) => ({ d, s: states[i] }))
    .filter((x) => x.s === "Frage" || x.s === "wartet")
    .sort((a, b) => rank(a.s) - rank(b.s) || (a.d.lastTurnEdgeAt ?? 0) - (b.d.lastTurnEdgeAt ?? 0))
    .map((x) => x.d);
  const working = states.filter((s) => s === "arbeitet").length;
  for (const [ctx, k] of agentKeys) {
    if (k.summary) {
      // Sammeltaste: Druck öffnet die am längsten wartende Sitzung.
      k.session = waiting[0] ?? null;
      const sig = `S|${waiting.length}|${working}|${k.session?.sessionId ?? "-"}`;
      if (sig === k.sig) continue;
      k.sig = sig;
      send({ event: "setTitle", context: ctx, payload: { title: "", target: 0 } });
      send({ event: "setImage", context: ctx, payload: { image: agents.renderSummary(waiting.length, working), target: 0 } });
      continue;
    }
    const d = list[k.slot - 1] ?? null;
    const state = d ? agents.stateOf(d, now) : "leer";
    const sig = `${d?.sessionId ?? "-"}|${d?.title ?? ""}|${state}`;
    k.session = d;
    if (sig === k.sig) continue;
    k.sig = sig;
    send({ event: "setTitle", context: ctx, payload: { title: "", target: 0 } });
    send({ event: "setImage", context: ctx, payload: { image: agents.render(d, state), target: 0 } });
  }
}

setInterval(refreshAgents, 1500);
