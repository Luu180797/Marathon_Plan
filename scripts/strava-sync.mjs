// Holt neue Aktivitäten aus Strava und schreibt sie in data.json.
// Läuft stündlich als GitHub Action (.github/workflows/strava-sync.yml).
// Braucht die Secrets STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET, STRAVA_REFRESH_TOKEN.
// Die Auswertung entspricht gpx() in index.html: gleiche Pulszonen, gleiche 5er-Pulsbereiche.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const FILE = "data.json";
const PLAN_START = "2026-12-14";
const PLAN_END = "2027-04-11";
const { STRAVA_CLIENT_ID: id, STRAVA_CLIENT_SECRET: secret, STRAVA_REFRESH_TOKEN: refresh } = process.env;
if (!id || !secret || !refresh) {
  console.error("STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET oder STRAVA_REFRESH_TOKEN fehlt.");
  process.exit(1);
}

async function api(path, token) {
  const r = await fetch("https://www.strava.com/api/v3" + path, { headers: { Authorization: "Bearer " + token } });
  if (r.status === 429) throw new Error("Strava-Limit erreicht, nächster Versuch beim nächsten Lauf der Action.");
  if (!r.ok) throw new Error(`Strava ${path}: HTTP ${r.status} ${await r.text()}`);
  return r.json();
}

const tokRes = await fetch("https://www.strava.com/oauth/token", {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ client_id: id, client_secret: secret, grant_type: "refresh_token", refresh_token: refresh }),
});
if (!tokRes.ok) {
  console.error("Strava-Login fehlgeschlagen: HTTP " + tokRes.status + ". Refresh-Token neu erstellen (scripts/strava-auth.mjs).");
  process.exit(1);
}
const tok = await tokRes.json();
if (tok.refresh_token && tok.refresh_token !== refresh)
  console.warn("Hinweis: Strava hat einen neuen Refresh-Token ausgegeben. Falls die Sync später fehlschlägt, Secret STRAVA_REFRESH_TOKEN erneuern.");

const data = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : { v: 1, ts: 0, done: {}, act: {}, mv: [], str: {} };
data.act ||= {};
const seen = new Set(data.strava || []);

const zi = (h) => (h < 130 ? 0 : h < 152 ? 1 : h < 172 ? 2 : h < 182 ? 3 : 4);
const gcost = (g) => (155.4 * g ** 5 - 30.4 * g ** 4 - 43.3 * g ** 3 + 46.3 * g ** 2 + 19.5 * g + 3.6) / 3.6;
const kind = (t) =>
  /Run$/.test(t) ? "Run" : /Ride$/.test(t) ? "Ride" : /Soccer/.test(t) ? "Fussball" : t === "WeightTraining" ? "Weight Training" : t;

function fromStreams(a, S) {
  const T = S.time?.data, D = S.distance?.data, H = S.heartrate?.data || [], E = S.altitude?.data;
  if (!T || !D || T.length < 2) return null;
  const n = T.length;
  const G = new Array(n).fill(0);
  if (E) {
    let j = 0, k = 0;
    for (let i = 0; i < n; i++) {
      while (D[i] - D[j] > 50) j++;
      if (k < i) k = i;
      while (k + 1 < n && D[k + 1] - D[i] <= 50) k++;
      const sp = D[k] - D[j];
      if (sp >= 30) G[i] = Math.max(-0.15, Math.min(0.15, (E[k] - E[j]) / sp));
    }
  }
  let s = 0, hs = 0, hn = 0, z2d = 0, z2t = 0;
  const zs = [0, 0, 0, 0, 0], HB = Array.from({ length: 15 }, () => [0, 0]);
  for (let i = 0; i < n; i++) {
    const h = H[i] || 0;
    if (h) { hs += h; hn++; }
    if (!i) continue;
    const m = D[i] - D[i - 1], dt = T[i] - T[i - 1];
    if (dt > 0 && dt <= 30 && m / dt > 0.5) {
      s += dt;
      if (h) zs[zi(h)] += dt;
      if (h >= 130 && h < 152) { z2d += m; z2t += dt; }
      if (s > 600 && m / dt > 1.8 && h >= 120 && h < 195) {
        const b = HB[Math.floor((h - 120) / 5)];
        b[0] += m * gcost((G[i] + G[i - 1]) / 2);
        b[1] += dt;
      }
    }
  }
  return [kind(a.sport_type || a.type), D[n - 1] / 1000, s, hn ? hs / hn : 0, zs, [z2d / 1000, z2t], HB.map((b) => [Math.round(b[0]), Math.round(b[1])])];
}

const after = Math.floor(new Date(PLAN_START + "T00:00:00Z").getTime() / 1000) - 86400;
const list = [];
for (let page = 1; ; page++) {
  const p = await api(`/athlete/activities?after=${after}&per_page=100&page=${page}`, tok.access_token);
  list.push(...p);
  if (p.length < 100) break;
}

let added = 0, replaced = 0;
for (const a of list) {
  const day = a.start_date_local.slice(0, 10);
  if (seen.has(a.id) || day < PLAN_START || day > PLAN_END) continue;
  let e = null;
  try {
    const S = await api(`/activities/${a.id}/streams?keys=time,distance,heartrate,altitude&key_by_type=true`, tok.access_token);
    e = fromStreams(a, S);
  } catch (err) {
    if (/Limit/.test(err.message)) throw err;
  }
  e ||= [kind(a.sport_type || a.type), (a.distance || 0) / 1000, a.moving_time || 0, a.average_heartrate || 0, [0, 0, 0, 0, 0], [0, 0]];
  const L = (data.act[day] ||= []);
  const i = L.findIndex((x) => x[0] === e[0] && Math.abs(x[1] - e[1]) < 0.3);
  if (i < 0) { L.push(e); added++; }
  else if (!L[i][6] && e[6]) { L[i] = e; replaced++; }
  seen.add(a.id);
  console.log(`${day} ${e[0]} ${e[1].toFixed(1)} km${e[3] ? ` · Ø Puls ${Math.round(e[3])}` : ""}`);
}

const ids = [...seen].sort((x, y) => x - y);
const changed = added || replaced || JSON.stringify(ids) !== JSON.stringify(data.strava || []);
if (changed) {
  data.strava = ids;
  if (added || replaced) data.ts = Date.now();
  writeFileSync(FILE, JSON.stringify(data, null, 1));
}
console.log(`${list.length} Aktivitäten geprüft · ${added} neu · ${replaced} ergänzt`);
