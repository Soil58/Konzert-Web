"use strict";
// Konzerte Hamburg: gemeinsame Oberfläche für Android-App (WebView) und Browser.
// Daten: data/konzerte.json (nur lesen), data/merkliste.json (lesen/schreiben), beides im privaten GitHub-Repo.

const $ = id => document.getElementById(id);
const WD = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const MO = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const pd = s => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d) };
const dl = s => { const x = pd(s); return WD[x.getDay()] + " " + x.getDate() + ". " + MO[x.getMonth()] };
const ds = s => { const x = pd(s); return WD[x.getDay()] + " " + String(x.getDate()).padStart(2, "0") + "." + String(x.getMonth() + 1).padStart(2, "0") + "." };
const e = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safe = u => /^https:\/\//.test(u || "") ? u : "";
const today = new Date(); today.setHours(0, 0, 0, 0);

const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v) } catch { return d } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)) } catch { } }
};
const native = window.Android || null;
const KA = window.KA_CONFIG || {};
// Testversion ohne Token: Konzertdaten aus der öffentlichen Quelle, Merkliste nur auf diesem Gerät.
const isPublic = () => !cfg.token && !!KA.publicData;

let cfg = Object.assign({ token: "", repo: "Soil58/Konzert-App", r1: true, r0: true }, LS.get("ka.cfg", {}));
let D = LS.get("ka.data", null);        // Inhalt von konzerte.json
let C = D?.konzerte || [];
let M = LS.get("ka.merk", {});          // Merkliste, inkl. Löschmarken {del:true}
let etag = LS.get("ka.etag", "");
let filter = "all", month = "all", query = "", venue = "";
let panelOpen = LS.get("ka.panel", false) === true, view = "list";
let syncMsg = "";

/* ---------- GitHub ---------- */
const gh = (path, opt = {}) => fetch(`https://api.github.com/repos/${cfg.repo}/contents/${path}`, {
  ...opt,
  headers: { Authorization: "Bearer " + cfg.token, "X-GitHub-Api-Version": "2022-11-28", ...(opt.headers || {}) }
});
const b64enc = s => { const b = new TextEncoder().encode(s); let t = ""; b.forEach(c => t += String.fromCharCode(c)); return btoa(t) };
const b64dec = s => { const t = atob(s.replace(/\s/g, "")); return new TextDecoder().decode(Uint8Array.from(t, c => c.charCodeAt(0))) };

function setData(j) {
  D = j; C = j.konzerte || [];
  LS.set("ka.data", j);
}

async function loadData() {
  if (!D) { // Mitgelieferter Stand (in der App enthalten)
    try { const r = await fetch("data/konzerte.json"); if (r.ok) setData(await r.json()) } catch { }
  }
  if (isPublic()) {
    try {
      const r = await fetch(KA.publicData, { cache: "no-store" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const j = await r.json();
      if (D && JSON.stringify(D) === JSON.stringify(j)) return "aktuell";
      setData(j);
      return "neu";
    } catch (x) { return "Fehler: " + (x.message || x) }
  }
  if (!cfg.token) return "kein Token";
  try {
    const h = { Accept: "application/vnd.github.raw+json" };
    if (etag && D) h["If-None-Match"] = etag;
    const r = await gh("data/konzerte.json", { headers: h, cache: "no-store" });
    if (r.status === 304) return "aktuell";
    if (!r.ok) throw new Error("HTTP " + r.status);
    const j = await r.json();
    etag = r.headers.get("ETag") || ""; LS.set("ka.etag", etag);
    setData(j);
    return "neu";
  } catch (x) { return "Fehler: " + (x.message || x) }
}

function merge(remote, local) {
  const out = {}, ids = new Set([...Object.keys(remote), ...Object.keys(local)]);
  const cut = Date.now() - 60 * 864e5;
  ids.forEach(id => {
    const a = remote[id], b = local[id];
    const v = !a ? b : !b ? a : (b.at > a.at ? b : a);
    if (v.del && v.at < cut) return;
    out[id] = v;
  });
  return out;
}
const canon = o => JSON.stringify(Object.keys(o).sort().map(k => [k, o[k]]));

let syncing = false, again = false;
async function syncMerk() {
  if (!cfg.token) return "kein Token";
  if (syncing) { again = true; return "läuft" }
  syncing = true;
  try {
    for (let i = 0; i < 3; i++) {
      const r = await gh("data/merkliste.json", { headers: { Accept: "application/vnd.github+json" }, cache: "no-store" });
      let remote = {}, sha = null;
      if (r.status === 200) { const j = await r.json(); sha = j.sha; remote = JSON.parse(b64dec(j.content)).items || {} }
      else if (r.status !== 404) throw new Error("HTTP " + r.status);
      const merged = merge(remote, M);
      M = merged; LS.set("ka.merk", M);
      if (canon(merged) === canon(remote)) return "ok";
      const body = { message: "Merkliste aktualisiert", content: b64enc(JSON.stringify({ items: merged }, null, 1)) };
      if (sha) body.sha = sha;
      const p = await gh("data/merkliste.json", { method: "PUT", body: JSON.stringify(body) });
      if (p.ok) return "ok";
      if (p.status !== 409 && p.status !== 422) throw new Error("HTTP " + p.status);
    }
    throw new Error("Konflikt");
  } catch (x) {
    return "Fehler: " + (x.message || x);
  } finally {
    syncing = false;
    if (again) { again = false; setTimeout(doSync, 200) }
  }
}

/* ---------- Abgleich ---------- */
let lastSync = 0;
async function doSync(force) {
  if (!force && Date.now() - lastSync < 30000) return;
  lastSync = Date.now();
  setSync("Abgleich …");
  const before = D?.generated;
  const a = await loadData();
  const b = await syncMerk();
  renderAll();
  const parts = [];
  if (a.startsWith("Fehler") || b.startsWith("Fehler")) parts.push("Offline oder Fehler, es gilt der gespeicherte Stand (" + (a.startsWith("Fehler") ? a : b) + ")");
  else if (isPublic()) parts.push("Aktualisiert " + new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" }));
  else if (!cfg.token) parts.push("Kein Token eingetragen, nur lokale Daten");
  else parts.push("Abgeglichen " + new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" }) + (a === "neu" && before !== D?.generated ? ", neue Konzertdaten geladen" : ""));
  setSync(parts.join(""));
  scheduleReminders();
}
function setSync(t) { syncMsg = t; $("sub").textContent = t || "Hamburg: Metal & Punk"; $("s-msg").textContent = t; $("refresh").classList.toggle("spin", t === "Abgleich …") }
let tmSync; const kick = () => { clearTimeout(tmSync); tmSync = setTimeout(() => doSync(true), 1500) };

/* ---------- Darstellung ---------- */
const ic = n => `<svg class="i"><use href="#i-${n}"/></svg>`;
const hasHint = id => !!(D?.hinweise?.[id] || C.find(x => x.id === id)?.w);
const hintBtn = () => `<button type="button" class="hintbtn" data-a="hint" aria-label="Hinweis zu diesem Konzert">${ic("warn")}</button>`;
const stOf = id => (M[id] && !M[id].del) ? M[id] : null;

const card = c => {
  const m = stOf(c.id), st = m?.status;
  return `<article class="c ${st ? "on" : ""}" data-id="${e(c.id)}">
<div class="tags"><span class="tag ${e(c.c)}">${e(c.g)}</span>${safe(c.a) ? `<a class="lab af" href="${e(c.a)}">antifaschistisch</a>` : ""}${hasHint(c.id) ? hintBtn() : ""}</div>
<h4>${e(c.b)}</h4>${c.s ? `<div class="sup">${e(c.s)}</div>` : ""}
<div class="meta"><div>${ic("place")}<span>${e(c.v)}</span></div>${c.t ? `<div>${ic("time")}<span>${e(c.t)}</span></div>` : ""}${c.p ? `<div>${ic("eur")}<span class="${c.so ? "so" : ""}">${e(c.p)}</span></div>` : ""}</div>
${c.n ? `<div class="note">${e(c.n)}</div>` : ""}
<div class="act ${safe(c.u) ? "" : "one"}">${st ? `<button class="btn" aria-pressed="true" data-a="unmerk">${ic("check")}${st === "ticket" ? "Ticket" : "Gemerkt"}</button>` : `<button class="btn fill" data-a="merk">${ic("mark")}Merken</button>`}${safe(c.u) ? `<a class="btn" href="${e(c.u)}">${ic("open")}Tickets</a>` : ""}${safe(c.l) ? `<a class="btn wide" href="${e(c.l)}">${ic("place")}Seite der Location</a>` : ""}</div></article>`;
};

// Suche ohne Rücksicht auf Groß/Klein und Umlaute/Akzente ("solstafir" findet "Sólstafir").
const norm = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss").toLowerCase().replace(/ø/g, "o").replace(/[’'`´]/g, "");
const venueName = v => String(v || "").replace(/ \(.*\)/, "");
const matches = c => (!venue || venueName(c.v) === venue) &&
  norm(query).split(/\s+/).every(w => norm([c.b, c.s, c.v].join(" ")).includes(w));

function renderHits(n, active) {
  $("hits").innerHTML = active ? `<div class="hits"><span>${n} Treffer</span><button class="btn" id="clear">Alles zurücksetzen</button></div>` : "";
}

// Zahl der aktiven Filter, damit man auch bei eingeklappter Liste sieht, dass gefiltert wird.
// In der Merkliste wirkt nur die Location.
function renderPanel() {
  const n = (venue ? 1 : 0) + (view === "list" ? (month !== "all" ? 1 : 0) + (filter !== "all" ? 1 : 0) : 0);
  $("panel").hidden = !panelOpen;
  $("chipbox").hidden = view !== "list";
  $("ftoggle").setAttribute("aria-expanded", panelOpen);
  $("ftoggle").classList.toggle("active", n > 0);
  $("ftoggle").textContent = `Filter${n ? ` (${n})` : ""} ${panelOpen ? "▴" : "▾"}`;
}

function renderVenues() {
  const names = [...new Set([...C.filter(c => pd(c.d) >= today), ...Object.values(M).filter(m => !m.del && m.v)].map(c => venueName(c.v)))].sort((a, b) => a.localeCompare(b, "de"));
  if (venue && !names.includes(venue)) venue = "";
  $("venue").innerHTML = `<option value="">Alle Locations</option>` + names.map(n => `<option${n === venue ? " selected" : ""}>${e(n)}</option>`).join("");
}

const monName = m => MO[+m.slice(5) - 1] + " " + m.slice(0, 4);
const monShort = m => MO[+m.slice(5) - 1].slice(0, 3) + " " + m.slice(2, 4);

function renderList() {
  if (!C.length) {
    $("days").innerHTML = `<p class="empty">${isPublic() ? "Noch keine Konzertdaten. Bitte mit Internetverbindung erneut öffnen." : "Noch keine Konzertdaten. Öffne „Mehr“, trage den Token ein und gleiche ab."}</p>`;
    $("abg").innerHTML = ""; return;
  }
  const rows = C.filter(c => (filter === "all" || (filter === "ticket" ? stOf(c.id)?.status === "ticket" : c.c === filter)) && (month === "all" || c.d.slice(0, 7) === month) && pd(c.d) >= today && matches(c));
  const active = query.trim() || venue || month !== "all" || filter !== "all";
  renderHits(rows.length, active);
  renderPanel();
  const by = {}; rows.forEach(c => (by[c.d] ??= []).push(c));
  const keys = Object.keys(by).sort(); let lastM = "";
  $("days").innerHTML = keys.length ? keys.map(k => {
    const m = k.slice(0, 7); let h = ""; if (m !== lastM) { lastM = m; h = `<h2 class="mon">${monName(m)}</h2>` }
    return h + `<h3 class="day">${dl(k)}<span>${by[k].length} ${by[k].length > 1 ? "Konzerte" : "Konzert"}</span></h3><div class="grid">${by[k].map(card).join("")}</div>`
  }).join("") : `<p class="empty">Keine Konzerte für diese Auswahl.</p>`;
  $("abg").innerHTML = D?.abgesagt_html ? `<h2>Abgesagt</h2>${D.abgesagt_html}` : "";
}

function renderMonths() {
  const mkeys = [...new Set(C.filter(c => pd(c.d) >= today).map(c => c.d.slice(0, 7)))].sort();
  $("months").innerHTML = `<button class="chip" data-m="all" aria-pressed="${month === "all"}">Alle Monate</button>` + mkeys.map(m => `<button class="chip" data-m="${m}" aria-pressed="${month === m}">${monShort(m)}</button>`).join("");
}

function renderGaps() {
  const mkeys = [...new Set(C.map(c => c.d.slice(0, 7)))].sort();
  const cnt = m => C.filter(c => c.d.slice(0, 7) === m).length;
  const mx = Math.max(1, ...mkeys.map(cnt)), N = D?.notes || {};
  $("gaps").innerHTML = mkeys.map(m => `<div class="box"><h3>${monName(m)}: ${cnt(m)} Konzerte</h3><div class="bar"><i style="width:${Math.round(cnt(m) / mx * 100)}%"></i></div><p>${e(N[m] || "")}</p></div>`).join("");
  $("infohtml").innerHTML = D?.info_html || "";
}

function renderMerk() {
  const L = Object.entries(M).filter(([, m]) => !m.del).map(([id, m]) => ({ id, ...m })).sort((a, b) => (a.d || "").localeCompare(b.d || ""));
  $("mc").textContent = L.length || ""; $("mc").dataset.n = L.length;
  const S = L.filter(matches);
  $("msg").textContent = L.length ? "Tippe auf „Ticket“, sobald du eine Karte hast. „Kalender“ legt den Termin an, mit 🎫 bei Ticket, sonst als Platzhalter." : "Noch leer. Tippe in der Übersicht bei einem Konzert auf „Merken“.";
  $("merk").innerHTML = L.length && !S.length ? `<p class="empty">Kein Eintrag passt zur Suche.</p><button class="btn" id="clear2">Suche zurücksetzen</button>` : L.length ? `<div class="grid">${S.map(m => {
    const past = m.d && pd(m.d) < today;
    return `<article class="c on" data-id="${e(m.id)}">
<div class="tags"><span class="tag">${e(m.d ? dl(m.d) : "")}${past ? " · vorbei" : ""}</span>${m.status === "ticket" ? `<span class="lab af">Ticket vorhanden</span>` : ""}${hasHint(m.id) ? hintBtn() : ""}</div>
<h4>${e(m.b)}</h4>${m.s ? `<div class="sup">${e(m.s)}</div>` : ""}
<div class="meta">${m.v ? `<div>${ic("place")}<span>${e(m.v)}</span></div>` : ""}${m.t ? `<div>${ic("time")}<span>${e(m.t)}</span></div>` : ""}${m.p ? `<div>${ic("eur")}<span>${e(m.p)}</span></div>` : ""}</div>
<div class="act"><button class="btn" data-a="int" aria-pressed="${m.status === "interesse"}">Interesse</button><button class="btn" data-a="tix" aria-pressed="${m.status === "ticket"}">${ic("eur")}Ticket</button>
<button class="btn fill" data-a="cal">${ic("cal")}Kalender</button>${safe(m.u) ? `<a class="btn" href="${e(m.u)}">${ic("open")}Tickets</a>` : `<span></span>`}${safe(m.l || C.find(x => x.id === m.id)?.l) ? `<a class="btn wide" href="${e(m.l || C.find(x => x.id === m.id)?.l)}">${ic("place")}Seite der Location</a>` : ""}
<button class="btn warn" data-a="del" style="grid-column:1/-1">${ic("del")}Entfernen</button></div></article>`
  }).join("")}</div>` : "";
}

function renderHead() {
  const f = C.filter(c => pd(c.d) >= today);
  const nv = new Set(f.map(c => c.v.replace(/ \(.*\)/, ""))).size;
  $("sum").innerHTML = f.length ? `<div class="sum"><div><b>${f.length}</b><span>Konzerte</span></div><div><b>${new Set(f.map(c => c.d)).size}</b><span>Tage</span></div><div><b>${nv}</b><span>Locations</span></div></div>` + (D?.generated ? `<p class="sumnote">Stand ${new Date(D.generated).toLocaleDateString("de-DE")}</p>` : "") : "";
}

function renderLoss() {
  $("lossnote").hidden = !isPublic();
  if (!isPublic()) return;
  $("lossnote-t").textContent = "Sie wird nur auf diesem Gerät gespeichert, ohne Sicherung. " + (native
    ? "Sie ist weg, wenn du die App deinstallierst oder ihre Daten löschst. Updates behalten sie."
    : "Sie ist weg, wenn du die Website-Daten löschst, ein privates Fenster nutzt oder das Gerät wechselst. Andere Browser und die Android-App haben eine eigene Liste." + (isIOS() ? " Auf dem iPhone: erst zum Home-Bildschirm hinzufügen, dann dort merken, denn Safari und das Symbol speichern getrennt." : ""))
    + " Wichtige Termine zusätzlich in den Kalender eintragen.";
}

function renderPublic() {
  renderLoss();
  $("tab-info").hidden = !D?.info_html;
  $("beta").hidden = !isPublic();
  $("remind").hidden = !native;
  if (!KA.publicData) { $("syncbox").open = true; return }
  if (!isPublic()) return;
  $("where").textContent = "Testversion: Merkliste und Einstellungen bleiben nur auf diesem Gerät.";
  const tips = [];
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const installed = navigator.standalone || window.matchMedia?.("(display-mode: standalone)").matches;
  if (!native && ios && !installed) tips.push(`<div class="box"><b>Auf dem iPhone:</b> In Safari auf „Teilen“ und dann „Zum Home-Bildschirm“ tippen. Sonst kann Safari die Merkliste nach einigen Tagen ohne Besuch löschen. Erinnerungen gibt es in der Browser-Version nicht.</div>`);
  if (!native && KA.apk && /Android/.test(navigator.userAgent)) tips.push(`<div class="box"><b>Android:</b> Mit der App gibt es zusätzlich Erinnerungen und den direkten Kalender-Eintrag.<p><a class="btn fill" href="${e(KA.apk)}" download>Android-App laden</a></p></div>`);
  $("tips").innerHTML = tips.join("");
}

function renderAll() { renderPublic(); renderHead(); renderVenues(); renderMonths(); renderList(); renderMerk(); renderGaps() }

/* ---------- Bereiche und Unterseiten ---------- */
const TABS = ["list", "merk", "info", "set"], PAGES = ["hint", "fb", "legal"];
let lastTab = "list";
function showView(v) {
  if (TABS.includes(v)) lastTab = v;
  [...TABS, ...PAGES].forEach(x => $("v-" + x).hidden = x !== v);
  document.querySelectorAll("#views button").forEach(x => x.setAttribute("aria-pressed", x.dataset.v === (PAGES.includes(v) ? lastTab : v)));
  $("find").hidden = v !== "list" && v !== "merk";
  view = v; renderPanel();
}
let backTo = 0;
function openPage(p) {
  backTo = scrollY;
  history.pushState({ page: p }, "");
  showView(p); scrollTo(0, 0);
}
addEventListener("popstate", ev => {
  const p = ev.state?.page;
  showView(p || lastTab);
  scrollTo(0, p ? 0 : backTo);
});

function renderHint(id) {
  const h = D?.hinweise?.[id], c = C.find(x => x.id === id);
  if (!h) { $("hint").innerHTML = `<div class="box"><h3>${e(c?.b || "")}</h3><p>${e(c?.w || "Kein Text vorhanden.")}</p></div>`; return }
  const list = a => `<ul>${(a || []).map(t => `<li>${e(t)}</li>`).join("")}</ul>`;
  $("hint").innerHTML = `<div class="box"><h3>${e(h.title)}</h3><p>${e(h.about)}</p></div>
<div class="box"><h3>Worauf sich der Verdacht stützt</h3>${list(h.points)}</div>
<div class="box"><h3>Was dagegen oder zur Einordnung spricht</h3>${list(h.counter)}</div>
<div class="box"><h3>Quellen</h3><ul>${(h.sources || []).filter(q => safe(q.url)).map(q => `<li><a href="${e(q.url)}">${e(q.label)}</a></li>`).join("")}</ul></div>`;
}

/* ---------- Feedback ---------- */
const FB_MAIL = "feedback@tejkl.app";
let fbCat = "Allgemein";
function appVersion() {
  try { if (native?.getVersion) return native.getVersion() + " (Android-App)" } catch { }
  return (KA.version || "unbekannt") + " (Browser)";
}
const fbBody = () => `${$("fb-text").value.trim()}\n\n-----\nKategorie: ${fbCat}\nApp-Version: ${appVersion()}\nGerät/Browser: ${navigator.userAgent}\n`;
function updateMail() {
  $("fb-send").href = `mailto:${FB_MAIL}?subject=${encodeURIComponent("Feedback Konzert-App Beta: " + fbCat)}&body=${encodeURIComponent(fbBody())}`;
}

/* ---------- Startfrage (nur Browser-Testversion) ---------- */
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isInstalled = () => navigator.standalone || !!window.matchMedia?.("(display-mode: standalone)").matches;
function askStart() {
  if (native || !KA.publicData || !KA.apk || cfg.token || isInstalled() || LS.get("ka.start", "") === "web") return;
  $("start-dl").href = KA.apk;
  if (isIOS()) {
    $("start-app").hidden = true;
    $("start-note").textContent = "Für iPhone und iPad gibt es keine App. Tipp: in Safari auf „Teilen“ und „Zum Home-Bildschirm“ tippen.";
  } else if (!/Android/.test(navigator.userAgent)) $("start-note").textContent = "Die App läuft nur auf Android-Handys. Öffne diese Seite dort, um sie zu installieren.";
  $("start").hidden = false;
}
$("start-web").addEventListener("click", () => { LS.set("ka.start", "web"); $("start").hidden = true });
$("start-app").addEventListener("click", () => { $("start-ask").hidden = true; $("start-how").hidden = false });
$("start-back").addEventListener("click", () => { $("start-ask").hidden = false; $("start-how").hidden = true });
$("start-legal").addEventListener("click", () => { LS.set("ka.start", "web"); $("start").hidden = true; showView("set"); openPage("legal") });

/* ---------- App-Update (nur Android-App) ---------- */
const canUpdate = !!native?.checkUpdate;
let upd = { state: "none" };
function checkUpdate() { if (!canUpdate || upd.state === "checking") return; upd = { state: "checking" }; renderUpdate(); native.checkUpdate() }
window.kaUpdate = o => {
  if (o.state === "idle") return;
  upd = { version: upd.version, ...o };
  renderUpdate();
};
const UP_READY = ["available", "permission", "confirm", "failed"];
function renderUpdate() {
  if (!canUpdate) return;
  const avail = [...UP_READY, "downloading", "installing"].includes(upd.state);
  $("upbanner").hidden = !avail;
  if (avail) $("upbanner-t").textContent = `Neue Version ${upd.version || ""} verfügbar`;
  const pct = upd.percent >= 0 ? ` ${upd.percent} %` : "";
  const [text, btn, on] = {
    none: ["Noch nicht gesucht", "Nach Updates suchen", true],
    checking: ["Suche nach Updates …", "Nach Updates suchen", false],
    uptodate: ["Du hast die neueste Version.", "Nach Updates suchen", true],
    checkfailed: [upd.message, "Erneut suchen", true],
    available: [`Version ${upd.version} ist da.`, "Jetzt aktualisieren", true],
    permission: ["Erlaube der App in der Android-Einstellung das Installieren von Apps und tippe dann hier erneut.", "Jetzt aktualisieren", true],
    downloading: [`Wird geladen …${pct}`, "Lädt", false],
    installing: ["Wird installiert …", "Bitte warten", false],
    confirm: ["Bitte die Installation bestätigen.", "Installation fortsetzen", true],
    failed: [upd.message, "Erneut versuchen", true]
  }[upd.state] || ["", "Nach Updates suchen", true];
  $("uptext").textContent = text; $("upbtn").textContent = btn; $("upbtn").disabled = !on;
}
if (canUpdate) {
  $("updbox").hidden = false;
  $("upver").textContent = native.getVersion?.() || "";
  $("upauto").checked = LS.get("ka.autoupd", true);
  $("upauto").addEventListener("change", ev => LS.set("ka.autoupd", ev.target.checked));
  $("upbtn").addEventListener("click", () => UP_READY.includes(upd.state) ? native.startUpdate() : checkUpdate());
  $("upbanner-go").addEventListener("click", () => { showView("set"); $("updbox").scrollIntoView({ block: "center" }) });
}

/* ---------- Kalender ---------- */
function calArgs(m) {
  const [y, mo, d] = m.d.split("-").map(Number), t = m.t || "";
  const mm = /Beginn\s*(\d{1,2}):(\d{2})/.exec(t) || /(\d{1,2}):(\d{2})/.exec(t);
  const allDay = !mm;
  const start = allDay ? new Date(y, mo - 1, d).getTime() : new Date(y, mo - 1, d, +mm[1], +mm[2]).getTime();
  const end = allDay ? start + 864e5 : start + 3 * 36e5;
  const ticket = m.status === "ticket";
  return {
    title: (ticket ? "🎫 " : "Platzhalter: ") + m.b, start, end, allDay, location: m.v || "",
    description: [m.s, ticket ? "Ticket vorhanden" : "Noch kein Ticket", m.p, m.t, m.u].filter(Boolean).join("\n")
  };
}
function toCal(id) {
  const m = M[id]; if (!m) return;
  const a = calArgs(m);
  if (native?.addToCalendar) { native.addToCalendar(JSON.stringify(a)); return }
  const f = n => new Date(n), p = n => String(n).padStart(2, "0");
  const dt = (n, day) => { const x = f(n); return day ? `${x.getFullYear()}${p(x.getMonth() + 1)}${p(x.getDate())}` : `${x.getFullYear()}${p(x.getMonth() + 1)}${p(x.getDate())}T${p(x.getHours())}${p(x.getMinutes())}00` };
  const esc = s => String(s).replace(/[\\;,]/g, c => "\\" + c).replace(/\n/g, "\\n");
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Konzerte//DE", "BEGIN:VEVENT", "UID:" + id + "@konzerte", "DTSTAMP:" + new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+/, ""),
    a.allDay ? "DTSTART;VALUE=DATE:" + dt(a.start, 1) : "DTSTART:" + dt(a.start), a.allDay ? "DTEND;VALUE=DATE:" + dt(a.end, 1) : "DTEND:" + dt(a.end),
    "SUMMARY:" + esc(a.title), "LOCATION:" + esc(a.location), "DESCRIPTION:" + esc(a.description), "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  const url = URL.createObjectURL(new Blob([ics], { type: "text/calendar" }));
  const l = document.createElement("a"); l.href = url; l.download = "konzert.ics"; document.body.appendChild(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/* ---------- Erinnerungen (nur in der App) ---------- */
function scheduleReminders() {
  if (!native?.setReminders) return;
  const out = [], now = Date.now();
  Object.entries(M).forEach(([id, m]) => {
    if (m.del || !m.d) return;
    const [y, mo, d] = m.d.split("-").map(Number);
    const info = [m.v, m.t].filter(Boolean).join(", ");
    if (cfg.r1) { const at = new Date(y, mo - 1, d - 1, 18, 0).getTime(); if (at > now) out.push({ id: id + "|1", at, title: "Morgen: " + m.b, text: info }) }
    if (cfg.r0) { const at = new Date(y, mo - 1, d, 12, 0).getTime(); if (at > now) out.push({ id: id + "|0", at, title: "Heute: " + m.b, text: info }) }
  });
  try { native.setReminders(JSON.stringify(out)) } catch { }
}

/* ---------- Merkliste ändern ---------- */
function put(id, data) { M[id] = { ...data, at: Date.now() }; LS.set("ka.merk", M); renderAll(); scheduleReminders(); kick() }

document.addEventListener("click", ev => {
  const b = ev.target.closest("button"); if (!b) return;
  if (b.id === "refresh") { doSync(true); return }
  if (b.id === "ftoggle") { panelOpen = !panelOpen; LS.set("ka.panel", panelOpen); renderPanel(); return }
  if (b.id === "clear" || b.id === "clear2") {
    query = venue = ""; month = filter = "all"; $("q").value = $("venue").value = "";
    document.querySelectorAll("#filters button").forEach(x => x.setAttribute("aria-pressed", x.dataset.f === "all"));
    renderMonths(); renderList(); renderMerk(); return
  }
  if (b.dataset.v) {
    if (history.state?.page) history.replaceState(null, "");
    showView(b.dataset.v); scrollTo(0, 0); return
  }
  if (b.classList.contains("back")) { history.back(); return }
  if (b.dataset.page) { if (b.dataset.page === "fb") updateMail(); openPage(b.dataset.page); return }
  if (b.dataset.cat) { fbCat = b.dataset.cat; document.querySelectorAll("#fbcat button").forEach(x => x.setAttribute("aria-pressed", x === b)); updateMail(); return }
  if (b.id === "fb-copy") {
    const t = "An: " + FB_MAIL + "\n\n" + fbBody();
    navigator.clipboard?.writeText(t).then(() => b.textContent = "Kopiert", () => b.textContent = "Kopieren nicht möglich");
    return
  }
  if (b.dataset.m) { month = b.dataset.m; renderMonths(); renderList(); return }
  if (b.dataset.f) { filter = b.dataset.f; document.querySelectorAll("#filters button").forEach(x => x.setAttribute("aria-pressed", x === b)); renderList(); return }
  const a = b.dataset.a, id = b.closest("article")?.dataset.id; if (!a || !id) return;
  if (a === "hint") { renderHint(id); openPage("hint"); return }
  if (a === "unmerk") { M[id] = { del: true, d: M[id]?.d, at: Date.now() }; LS.set("ka.merk", M); renderAll(); scheduleReminders(); kick(); return }
  if (a === "merk") {
    const c = C.find(x => x.id === id); if (!c) return;
    put(id, { b: c.b, s: c.s || "", d: c.d, v: c.v, g: c.g || "", t: c.t || "", p: c.p || "", u: c.u || "", l: c.l || "", status: "interesse" });
  } else if (a === "int" || a === "tix") put(id, { ...M[id], status: a === "tix" ? "ticket" : "interesse" });
  else if (a === "cal") toCal(id);
  else if (a === "del") { M[id] = { del: true, d: M[id]?.d, at: Date.now() }; LS.set("ka.merk", M); renderAll(); scheduleReminders(); kick() }
});

$("q").addEventListener("input", ev => { query = ev.target.value; renderList(); renderMerk() });
$("q").addEventListener("keydown", ev => { if (ev.key === "Enter") ev.target.blur() });
$("venue").addEventListener("change", ev => { venue = ev.target.value; renderList(); renderMerk() });

$("add").addEventListener("submit", ev => {
  ev.preventDefault();
  const b = $("a-b").value.trim(), d = $("a-d").value; if (!b || !d) return;
  const id = d + "-eigen-" + Math.random().toString(36).slice(2, 8);
  put(id, { b, d, v: $("a-v").value.trim(), t: $("a-t").value.trim(), u: safe($("a-u").value.trim()), s: "", p: "", status: "interesse", eigen: true });
  ev.target.reset();
});

$("fb-text").addEventListener("input", updateMail);
$("fbf").addEventListener("submit", ev => ev.preventDefault());

$("setf").addEventListener("submit", ev => {
  ev.preventDefault();
  cfg = { token: $("s-token").value.trim(), repo: $("s-repo").value.trim() || "Soil58/Konzert-App", r1: $("s-r1").checked, r0: $("s-r0").checked };
  LS.set("ka.cfg", cfg); etag = ""; LS.set("ka.etag", "");
  native?.saveConfig?.(JSON.stringify(cfg));
  doSync(true);
  if (LS.get("ka.autoupd", true)) checkUpdate();
});

function fillSettings() { $("s-token").value = cfg.token; $("s-repo").value = cfg.repo; $("s-r1").checked = cfg.r1; $("s-r0").checked = cfg.r0 }

document.addEventListener("visibilitychange", () => { if (!document.hidden) doSync() });
fillSettings();
renderAll();
if (KA.sw && !native && "serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => { });
native?.saveConfig?.(JSON.stringify(cfg));
try { if (native?.getVersion) $("ver").textContent = native.getVersion(); else if (KA.version) $("ver").textContent = KA.version } catch { }
doSync(true);
askStart();
// Browser bitten, den Speicher nicht bei Platzmangel zu räumen (keine Garantie).
if (!native) navigator.storage?.persist?.().catch(() => { });
if (LS.get("ka.autoupd", true)) checkUpdate();
