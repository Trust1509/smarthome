// Claude-Agent-Tasten: zeigen die mit Stern markierten Claude-Code-Sitzungen des
// Claude-Desktop (Windows) und öffnen sie per Tastendruck.
//
// Quelle: %APPDATA%\Claude\claude-code-sessions\*\*\local_*.json (internes,
// undokumentiertes Format des Desktop – nur gelesen, nie geschrieben).
// Zustand je Sitzung:
//   Frage    – die Sitzung wartet auf deine Antwort in einer Rückfrage
//              (AskUserQuestion im CLI-Transkript ohne Antwort), auch wenn
//              du sie schon angesehen hast
//   arbeitet – letztes Zug-Ende liegt (fast) auf deiner letzten Nachricht
//              (der Desktop setzt lastTurnEdgeAt beim Zug-Start) und es gab
//              kürzlich Aktivität
//   wartet   – Zug ist fertig und du hast die Sitzung seither nicht angesehen
//   ruht     – fertig und schon angesehen
// Tastendruck: claude://code/continue?session=<id>
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const ROOT = path.join(process.env.APPDATA ?? "", "Claude", "claude-code-sessions");
const ACTIVE_MS = 15 * 60 * 1000;

function listStarred() {
  const out = [];
  let accounts = [];
  try {
    accounts = fs.readdirSync(ROOT, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return out;
  }
  for (const a of accounts) {
    let orgs = [];
    try {
      orgs = fs.readdirSync(path.join(ROOT, a.name), { withFileTypes: true }).filter((d) => d.isDirectory());
    } catch {
      continue;
    }
    for (const o of orgs) {
      const dir = path.join(ROOT, a.name, o.name);
      let files = [];
      try {
        files = fs.readdirSync(dir).filter((f) => /^local_.*\.json$/.test(f));
      } catch {
        continue;
      }
      for (const f of files) {
        let d;
        try {
          d = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
        } catch {
          continue;
        }
        if (d && d.isStarred && !d.isArchived) out.push(d);
      }
    }
  }
  out.sort((x, y) => (x.createdAt ?? 0) - (y.createdAt ?? 0));
  return out;
}

// Offene Rückfrage: das CLI-Transkript (~/.claude/projects/*/<cliSessionId>.jsonl) endet mit einer
// AskUserQuestion, zu der noch keine Antwort (tool_result) geschrieben ist. Die Desktop-Felder
// zeigen das nicht. Transkripte können Hunderte MB groß sein: nur das Ende lesen und das Ergebnis
// zwischenspeichern, solange sich Größe und Änderungszeit nicht ändern.
const PROJECTS = path.join(process.env.USERPROFILE ?? process.env.HOME ?? "", ".claude", "projects");
const TAIL_BYTES = 256 * 1024;
const pathCache = new Map(); // cliSessionId -> { file, checkedAt }
const askCache = new Map(); // file -> { size, mtimeMs, pending }

function transcriptOf(id, now) {
  if (!id) return null;
  const hit = pathCache.get(id);
  if (hit && (hit.file || now - hit.checkedAt < 60000)) return hit.file;
  let file = null;
  try {
    for (const d of fs.readdirSync(PROJECTS)) {
      const fp = path.join(PROJECTS, d, `${id}.jsonl`);
      if (fs.existsSync(fp)) {
        file = fp;
        break;
      }
    }
  } catch {
    /* kein Projektordner */
  }
  pathCache.set(id, { file, checkedAt: now });
  return file;
}

function hasOpenQuestion(d, now = Date.now()) {
  const file = transcriptOf(d.cliSessionId, now);
  if (!file) return false;
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    pathCache.delete(d.cliSessionId);
    return false;
  }
  const c = askCache.get(file);
  if (c && c.size === st.size && c.mtimeMs === st.mtimeMs) return c.pending;
  let pending = false;
  try {
    const n = Math.min(st.size, TAIL_BYTES);
    const buf = Buffer.alloc(n);
    const fd = fs.openSync(file, "r");
    try {
      fs.readSync(fd, buf, 0, n, st.size - n);
    } finally {
      fs.closeSync(fd);
    }
    let lastAsk = null;
    const answered = new Set();
    // erste Zeile kann angeschnitten sein; unlesbare Zeilen überspringen
    for (const line of buf.toString("utf8").split("\n")) {
      if (!line.includes('"tool_')) continue;
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      const content = e?.message?.content;
      if (!Array.isArray(content)) continue;
      for (const x of content) {
        if (x?.type === "tool_use" && x.name === "AskUserQuestion") lastAsk = x.id;
        else if (x?.type === "tool_result") answered.add(x.tool_use_id);
      }
    }
    pending = !!lastAsk && !answered.has(lastAsk);
  } catch {
    pending = false;
  }
  askCache.set(file, { size: st.size, mtimeMs: st.mtimeMs, pending });
  return pending;
}

function stateOf(d, now = Date.now()) {
  if (hasOpenQuestion(d, now)) return "Frage";
  const user = d.latestUserFrameAt ?? 0;
  const edge = d.lastTurnEdgeAt ?? 0;
  const act = d.lastActivityAt ?? 0;
  const focus = d.lastFocusedAt ?? 0;
  if (edge - user < 1500 && user > 0 && now - act < ACTIVE_MS) return "arbeitet";
  if (edge > focus) return "wartet";
  return "ruht";
}

const COLORS = { Frage: "#d9730d", arbeitet: "#1f7a3a", wartet: "#d9730d", ruht: "#3a3f44", leer: "#1b1d1f" };

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function wrap(title, width = 11, maxLines = 3) {
  const words = String(title).split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= width) cur = next;
    else {
      if (cur) lines.push(cur);
      cur = w.length > width ? w.slice(0, width - 1) + "…" : w;
    }
    if (lines.length === maxLines) break;
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  if (lines.length === maxLines && words.join(" ").length > lines.join(" ").length) {
    lines[maxLines - 1] = lines[maxLines - 1].slice(0, width - 1) + "…";
  }
  return lines;
}

function render(d, state) {
  const bg = COLORS[state] ?? COLORS.leer;
  const lines = d ? wrap(d.title || "Sitzung") : ["—"];
  const startY = 62 - (lines.length - 1) * 13;
  const text = lines
    .map((l, i) => `<text x="72" y="${startY + i * 26}" font-size="22" font-family="Segoe UI, Arial" font-weight="600" fill="#fff" text-anchor="middle">${esc(l)}</text>`)
    .join("");
  const label = d ? state : "frei";
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">` +
    `<rect width="144" height="144" rx="18" fill="${bg}"/>${text}` +
    `<text x="72" y="128" font-size="17" font-family="Segoe UI, Arial" fill="#ffffff" fill-opacity="0.85" text-anchor="middle">${esc(label)}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

function openSession(d, log = () => {}) {
  if (!d?.sessionId) return;
  // "/continue" öffnet die genannte Sitzung; "/needs-input" fällt auf eine neue
  // Sitzung zurück, wenn die Sitzung gerade nicht auf Eingabe wartet.
  const url = `claude://code/continue?session=${encodeURIComponent(d.sessionId)}`;
  // Link über die Windows-Shell öffnen (wie ein Klick) und das Claude-Fenster nach vorne holen.
  const ps =
    `Start-Process '${url.replace(/'/g, "''")}'; Start-Sleep -Milliseconds 400; ` +
    `$w = New-Object -ComObject WScript.Shell; [void]$w.AppActivate('Claude')`;
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps], {
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let err = "";
  child.stderr.on("data", (b) => (err += b));
  child.on("error", (e) => log(`Agent öffnen: ${e.message}`));
  child.on("exit", (code) => log(`Agent öffnen „${d.title}“: Exit ${code}${err ? " – " + err.trim().slice(0, 200) : ""}`));
}

// Sammeltaste: Anzahl wartender / arbeitender markierter Sitzungen.
function renderSummary(waiting, working) {
  const bg = waiting > 0 ? COLORS.wartet : working > 0 ? COLORS.arbeitet : COLORS.ruht;
  const big = waiting > 0 ? String(waiting) : working > 0 ? String(working) : "✓";
  const small = waiting > 0 ? (waiting === 1 ? "wartet" : "warten") : working > 0 ? "arbeiten" : "alle ruhig";
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">` +
    `<rect width="144" height="144" rx="18" fill="${bg}"/>` +
    `<text x="72" y="34" font-size="20" font-family="Segoe UI, Arial" font-weight="600" fill="#ffffff" text-anchor="middle">Agents</text>` +
    `<text x="72" y="96" font-size="58" font-family="Segoe UI, Arial" font-weight="700" fill="#ffffff" text-anchor="middle">${esc(big)}</text>` +
    `<text x="72" y="128" font-size="17" font-family="Segoe UI, Arial" fill="#ffffff" fill-opacity="0.85" text-anchor="middle">${esc(small)}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

module.exports = { listStarred, stateOf, render, renderSummary, openSession };
