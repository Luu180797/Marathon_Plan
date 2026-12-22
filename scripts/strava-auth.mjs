// Einmalige Strava-Anmeldung: liefert den Refresh-Token für das GitHub-Secret STRAVA_REFRESH_TOKEN.
// Start: node scripts/strava-auth.mjs
// Voraussetzung: In der Strava-API-App ist "Authorization Callback Domain" = localhost.
import http from "node:http";
import { exec } from "node:child_process";
import readline from "node:readline/promises";

const PORT = 8723;
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const id = (await rl.question("Strava Client ID: ")).trim();
const secret = (await rl.question("Strava Client Secret: ")).trim();
rl.close();

const redirect = `http://localhost:${PORT}/`;
const url = `https://www.strava.com/oauth/authorize?client_id=${encodeURIComponent(id)}&response_type=code&redirect_uri=${encodeURIComponent(redirect)}&approval_prompt=force&scope=read,activity:read_all`;

const server = http.createServer(async (req, res) => {
  const q = new URL(req.url, redirect).searchParams;
  const code = q.get("code");
  if (!code) { res.end(q.get("error") ? "Abgebrochen: " + q.get("error") : ""); return; }
  if (!(q.get("scope") || "").includes("activity:read_all")) {
    res.end("Bitte erneut versuchen und den Haken bei 'View data about your private activities' gesetzt lassen.");
    return;
  }
  const r = await fetch("https://www.strava.com/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: id, client_secret: secret, code, grant_type: "authorization_code" }),
  });
  const j = await r.json();
  if (!r.ok || !j.refresh_token) {
    res.end("Fehler beim Token-Tausch. Details im Terminal.");
    console.error("\nFehler:", r.status, JSON.stringify(j));
    server.close();
    return;
  }
  res.end("Fertig. Du kannst dieses Fenster schliessen und zum Terminal zurückkehren.");
  console.log(`\nAngemeldet als ${j.athlete?.firstname ?? ""} ${j.athlete?.lastname ?? ""}`.trimEnd());
  console.log("\nTrage diese drei Werte in GitHub ein (Repo → Settings → Secrets and variables → Actions → New repository secret):\n");
  console.log("  STRAVA_CLIENT_ID      " + id);
  console.log("  STRAVA_CLIENT_SECRET  (dein Client Secret)");
  console.log("  STRAVA_REFRESH_TOKEN  " + j.refresh_token + "\n");
  server.close();
});

server.listen(PORT, () => {
  console.log("\nÖffne diese Adresse im Browser und bestätige mit 'Authorize':\n\n" + url + "\n");
  const open = process.platform === "win32" ? `start "" "${url}"` : process.platform === "darwin" ? `open "${url}"` : `xdg-open "${url}"`;
  exec(open, () => {});
});
