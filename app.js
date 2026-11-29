'use strict';
/* Winterdienst – Handy-App (PWA). Alle Daten bleiben lokal auf dem Gerät. */

const DOP = 'https://wmtsod1.bayernwolke.de/wmts/by_dop/smerc/{z}/{x}/{y}';
const LBL = 'https://wmtsod1.bayernwolke.de/wmts/by_label/smerc/{z}/{x}/{y}';
const ATTR = 'Luftbild: © Bayerische Vermessungsverwaltung · Route: © OSRM, OpenStreetMap';
const OSRM = 'https://router.project-osrm.org/route/v1/driving/';
const ARRIVE_M = 40;      // Ankunftsradius in Metern
const OFFROUTE_M = 90;    // ab hier neue Route (nur mit Netz)
const TILE_CACHE = 'wd-tiles';

/* ---------- Hilfen ---------- */
const $ = (id) => document.getElementById(id);
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { toast('Speicher voll – bitte Tage senden'); } },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} }
};
const pad = (n) => String(n).padStart(2, '0');
const hhmm = (d = new Date()) => pad(d.getHours()) + ':' + pad(d.getMinutes());
const ymd = (d = new Date()) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const WD = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
function dayLabel(s) { const [y, m, d] = s.split('-').map(Number); const dt = new Date(y, m - 1, d); return WD[dt.getDay()] + ', ' + pad(d) + '.' + pad(m) + '.'; }
const LEIST = { rs: 'Räumen & streuen', s: 'Nur streuen' };
function fmtDist(m) { if (m == null || !isFinite(m)) return ''; if (m < 1000) return (Math.round(m / 10) * 10) + ' m'; return (m / 1000).toFixed(1).replace('.', ',') + ' km'; }
function hav(a, b) { const R = 6371000, r = Math.PI / 180; const dLa = (b[0] - a[0]) * r, dLo = (b[1] - a[1]) * r; const s = Math.sin(dLa / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(s)); }
function segDist(p, a, b) { // Punkt-Strecke in Metern (lokal eben)
  const k = Math.cos(p[0] * Math.PI / 180) * 111320, kl = 110540;
  const ax = (a[1] - p[1]) * k, ay = (a[0] - p[0]) * kl, bx = (b[1] - p[1]) * k, by = (b[0] - p[0]) * kl;
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  let t = L ? -(ax * dx + ay * dy) / L : 0; t = Math.max(0, Math.min(1, t));
  return Math.hypot(ax + t * dx, ay + t * dy);
}
function lineDist(p, coords) { let m = Infinity; for (let i = 1; i < coords.length; i++) m = Math.min(m, segDist(p, coords[i - 1], coords[i])); return m; }
let toastT;
function toast(msg, ms = 2600) { const t = $('toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => { t.style.display = 'none'; }, ms); }

/* ---------- Tour aus Link ---------- */
function b64uToBytes(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
async function inflate(bytes) { const st = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')); return await new Response(st).text(); }
function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
function extractT(link) { const m = String(link || '').match(/[#&?]t=([A-Za-z0-9_-]+)/); return m ? m[1] : null; }
async function decodeTour(str) {
  const t = JSON.parse(await inflate(b64uToBytes(str)));
  if (!t || t.k !== 'wd-tour' || !Array.isArray(t.items) || !t.s) throw new Error('Format');
  return t;
}
async function importFromString(str, quiet) {
  let t;
  try { t = await decodeTour(str); } catch (e) { if (!quiet) toast('Link ungültig'); return false; }
  const id = hashStr(str);
  if (id === LS.get('tourId')) return true; // schon geladen
  if (LS.get('day')) { toast('Laufende Tour wird erst beendet'); return false; }
  LS.set('tour', t); LS.set('tourId', id); LS.del('routes'); LS.del('prefetched');
  tour = t; tourId = id; routes = null;
  toast('Tour „' + (t.n || 'Tour') + '“ geladen');
  prepareOffline();
  return true;
}

/* ---------- Zustand ---------- */
let tour = LS.get('tour', null);
let tourId = LS.get('tourId', null);
let routes = LS.get('routes', null); // {id, legs:[{c:[[lat,lng]], s:[step]}]}
if (routes && routes.id !== tourId) routes = null;
let day = LS.get('day', null);       // laufender Tag
let pos = null;                      // {p:[lat,lng], acc}
let navStep = 1, follow = true, followT, lastReroute = 0, wake = null;

/* ---------- Karte ---------- */
const map = L.map('map', { zoomControl: false, attributionControl: true, maxZoom: 20 });
map.attributionControl.setPrefix(false);
L.tileLayer(DOP, { maxNativeZoom: 19, maxZoom: 20, attribution: ATTR }).addTo(map);
L.tileLayer(LBL, { maxNativeZoom: 19, maxZoom: 20 }).addTo(map);
const gShapes = L.layerGroup().addTo(map);
const gRoute = L.layerGroup().addTo(map);
const meMarker = L.marker([0, 0], { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [18, 18] }), interactive: false, zIndexOffset: 1000 });
const destIcon = L.divIcon({ className: '', html: '<div class="dest"></div>', iconSize: [18, 18] });
map.on('dragstart', () => { follow = false; clearTimeout(followT); followT = setTimeout(() => { follow = true; }, 15000); });
map.setView([47.69, 10.33], 14);

function drawShapes(item) {
  gShapes.clearLayers();
  if (!item) return;
  (item.g || []).forEach((s) => {
    const o = { color: '#64D2FF', weight: 3, fillColor: '#64D2FF', fillOpacity: 0.3, interactive: false };
    if (s.t === 'p') L.polygon(s.c, o).addTo(gShapes);
    else L.polyline(s.c, { color: '#64D2FF', weight: 8, opacity: 0.75, interactive: false }).addTo(gShapes);
  });
}
function itemBounds(item) {
  const pts = [item.p]; (item.g || []).forEach((s) => s.c.forEach((c) => pts.push(c)));
  return L.latLngBounds(pts);
}
function bottomPad(screenId) { const el = document.querySelector('#' + screenId + ' .bottom'); return el ? el.offsetHeight + 30 : 200; }
function topPad(screenId) { const el = document.querySelector('#' + screenId + ' .top'); return el ? el.offsetHeight + 40 : 100; }

/* ---------- Screens ---------- */
const SCREENS = ['s-start', 's-fahrt', 's-ort', 's-done', 's-menu', 's-empty'];
let cur = null;
function show(id) { SCREENS.forEach((s) => $(s).classList.toggle('on', s === id)); cur = id; }

function render() {
  if (!tour) { show('s-empty'); return; }
  if (!day) return renderStart();
  if (day.phase === 'ort') return renderOrt();
  return renderFahrt();
}
function renderStart() {
  show('s-start');
  $('start-label').textContent = tour.s.a || 'Start';
  gShapes.clearLayers(); gRoute.clearLayers();
  L.circleMarker(tour.s.p, { radius: 7, color: '#fff', weight: 2, fillColor: '#8E8E93', fillOpacity: 1, interactive: false }).addTo(gRoute);
  map.setView(pos ? pos.p : tour.s.p, 17);
}
function currentItem() { return tour.items[day.idx]; }
function legFrom() { return day.idx === 0 ? tour.s.p : tour.items[day.idx - 1].p; }
function renderFahrt() {
  show('s-fahrt');
  const it = currentItem();
  $('f-addr').textContent = it.a;
  navStep = 1;
  drawShapes(it);
  drawRoute();
  if (pos && follow) map.setView(pos.p, 17); else fitLeg();
  updateNav();
}
function fitLeg() {
  const leg = getLeg(); const it = currentItem();
  const pts = leg ? leg.c : [legFrom(), it.p];
  map.fitBounds(L.latLngBounds(pts), { paddingTopLeft: [20, topPad('s-fahrt')], paddingBottomRight: [20, bottomPad('s-fahrt')], maxZoom: 18 });
}
function renderOrt() {
  show('s-ort');
  const it = currentItem();
  $('o-addr').textContent = it.a;
  const n = (it.n || '').trim();
  $('o-notebox').style.display = n ? 'flex' : 'none';
  $('o-note').textContent = n;
  gRoute.clearLayers();
  drawShapes(it);
  requestAnimationFrame(() => map.fitBounds(itemBounds(it).pad(0.15), { paddingTopLeft: [10, topPad('s-ort')], paddingBottomRight: [10, bottomPad('s-ort')], maxZoom: 19 }));
}

/* ---------- Route & Navigation ---------- */
function getLeg() { return routes && routes.legs ? routes.legs[day.idx] : null; }
function drawRoute() {
  gRoute.clearLayers();
  const it = currentItem(); const leg = getLeg();
  if (leg) L.polyline(leg.c, { color: '#0A84FF', weight: 7, opacity: 0.95, interactive: false }).addTo(gRoute);
  else L.polyline([pos ? pos.p : legFrom(), it.p], { color: '#0A84FF', weight: 4, dashArray: '8 10', interactive: false }).addTo(gRoute);
  L.marker(it.p, { icon: destIcon, interactive: false }).addTo(gRoute);
}
const ARROW = { straight: 0, 'slight right': 45, right: 90, 'sharp right': 135, uturn: 180, 'sharp left': -135, left: -90, 'slight left': -45 };
function setTurnIcon(step) {
  const ico = $('turn-ico');
  if (!step) { ico.innerHTML = '<path d="M12 20V5M6 11l6-6 6 6"/>'; ico.style.transform = ''; return; }
  if (step.y === 'arrive') { ico.innerHTML = '<path d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11z"/><circle cx="12" cy="10" r="2"/>'; ico.style.transform = ''; return; }
  if (/roundabout|rotary/.test(step.y)) { ico.innerHTML = '<circle cx="12" cy="13" r="5"/><path d="M12 8V3M9 5l3-3 3 3M12 18v4"/>'; ico.style.transform = ''; return; }
  ico.innerHTML = step.m === 'uturn' ? '<path d="M8 20V9a4 4 0 0 1 8 0v4M13 10l3 3 3-3"/>' : '<path d="M12 20V5M6 11l6-6 6 6"/>';
  ico.style.transform = step.m === 'uturn' ? '' : 'rotate(' + (ARROW[step.m] || 0) + 'deg)';
}
function stepText(s) {
  const dir = { left: 'links', right: 'rechts', 'slight left': 'leicht links', 'slight right': 'leicht rechts', 'sharp left': 'scharf links', 'sharp right': 'scharf rechts', straight: 'geradeaus', uturn: 'wenden' }[s.m] || '';
  const on = s.n ? ' auf ' + s.n : '';
  const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1);
  switch (s.y) {
    case 'arrive': return 'Ziel erreicht';
    case 'roundabout': case 'rotary': case 'roundabout turn': case 'exit roundabout': case 'exit rotary':
      return 'Im Kreisverkehr ' + (s.e ? s.e + '. Ausfahrt' : 'ausfahren') + on;
    case 'end of road': return 'Am Straßenende ' + (dir || 'abbiegen') + on;
    case 'fork': return 'An der Gabelung ' + (dir || 'halten') + on;
    case 'merge': return 'Einfädeln' + on;
    case 'on ramp': return 'Auffahrt nehmen' + on;
    case 'off ramp': return 'Ausfahrt nehmen' + on;
    case 'depart': return 'Losfahren' + on;
    case 'continue': case 'new name': return (!dir || s.m === 'straight' ? 'Weiter geradeaus' : 'Weiter ' + dir) + on;
    default:
      if (s.m === 'uturn') return 'Wenden' + on;
      if (!dir || s.m === 'straight') return 'Geradeaus' + on;
      return cap(dir) + ' abbiegen' + on;
  }
}
function updateNav() {
  if (cur !== 's-fahrt' || !day) return;
  const it = currentItem(); const leg = getLeg();
  const here = pos ? pos.p : legFrom();
  if (!leg) {
    setTurnIcon(null);
    const d = hav(here, it.p);
    $('turn-dist').textContent = fmtDist(d);
    $('turn-txt').textContent = 'Luftlinie – Route ohne Netz nicht verfügbar';
    $('f-dist').textContent = fmtDist(d);
    return;
  }
  const st = leg.s;
  while (pos && navStep < st.length - 1 && hav(pos.p, st[navStep].l) < 22) navStep++;
  const s = st[Math.min(navStep, st.length - 1)];
  let rest = hav(here, s.l);
  for (let j = navStep; j < st.length; j++) rest += st[j].d || 0;
  setTurnIcon(s);
  $('turn-dist').textContent = fmtDist(hav(here, s.l));
  $('turn-txt').textContent = stepText(s);
  $('f-dist').textContent = fmtDist(rest);
}
function parseRoute(json) {
  const r = json && json.routes && json.routes[0]; if (!r) return null;
  const toLL = (c) => [Math.round(c[1] * 1e6) / 1e6, Math.round(c[0] * 1e6) / 1e6];
  return r.legs.map((leg, i) => ({
    c: null, // wird unten gefüllt
    s: leg.steps.map((x) => ({ l: toLL(x.maneuver.location), y: x.maneuver.type, m: x.maneuver.modifier || '', n: x.name || '', e: x.maneuver.exit || 0, d: Math.round(x.distance) })),
    _g: leg.steps.flatMap((x) => x.geometry.coordinates.map(toLL))
  })).map((l) => ({ c: l._g, s: l.s }));
}
async function fetchRoute(points) {
  const q = points.map((p) => p[1] + ',' + p[0]).join(';');
  const res = await fetch(OSRM + q + '?overview=false&steps=true&geometries=geojson', { cache: 'no-store' });
  if (!res.ok) throw new Error('Route ' + res.status);
  return parseRoute(await res.json());
}
async function loadRoutes() {
  if (!tour || (routes && routes.id === tourId)) return;
  const pts = [tour.s.p].concat(tour.items.map((x) => x.p));
  const legs = [];
  for (let i = 0; i < pts.length - 1; i += 1) { // je Abschnitt einzeln, robust gegen Fehler
    try { const l = await fetchRoute([pts[i], pts[i + 1]]); legs.push(l ? l[0] : null); } catch (e) { legs.push(null); }
  }
  routes = { id: tourId, legs }; LS.set('routes', routes);
}
async function maybeReroute() {
  if (!pos || !day || cur !== 's-fahrt' || !navigator.onLine) return;
  const leg = getLeg();
  const off = leg ? lineDist(pos.p, leg.c) : Infinity;
  if (off < OFFROUTE_M || Date.now() - lastReroute < 30000) return;
  lastReroute = Date.now();
  try {
    const l = await fetchRoute([pos.p, currentItem().p]);
    if (l && l[0]) { if (!routes) routes = { id: tourId, legs: [] }; routes.legs[day.idx] = l[0]; LS.set('routes', routes); navStep = 1; drawRoute(); updateNav(); }
  } catch (e) {}
}

/* ---------- GPS ---------- */
function onPos(p) {
  pos = { p: [p.coords.latitude, p.coords.longitude], acc: p.coords.accuracy };
  meMarker.setLatLng(pos.p); if (!map.hasLayer(meMarker)) meMarker.addTo(map);
  if (cur === 's-start' && follow) map.setView(pos.p, Math.max(map.getZoom(), 16), { animate: false });
  if (cur === 's-fahrt') {
    if (follow) map.setView(pos.p, Math.max(map.getZoom(), 17), { animate: true });
    updateNav(); checkArrival(); maybeReroute();
  }
}
function checkArrival() {
  if (!pos || pos.acc > 60 || !day || day.phase !== 'fahrt') return;
  const it = currentItem();
  let d = hav(pos.p, it.p);
  (it.g || []).forEach((s) => { d = Math.min(d, s.c.length > 1 ? lineDist(pos.p, s.c) : hav(pos.p, s.c[0])); });
  if (d <= ARRIVE_M) arrive(false);
}
function startGPS() {
  if (!('geolocation' in navigator)) { toast('Kein GPS verfügbar – Ankunft bitte per Knopf'); return; }
  navigator.geolocation.watchPosition(onPos, (e) => { if (e.code === 1) toast('Standort nicht erlaubt – Ankunft bitte per Knopf'); }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
}

/* ---------- Ablauf ---------- */
function saveDay() { LS.set('day', day); }
function startDay(leistung) {
  if (!tour.items.length) { toast('Die Tour hat keine Adressen'); return; }
  day = { date: ymd(), leistung, beginn: hhmm(), idx: 0, phase: 'fahrt', arr: {} };
  saveDay(); follow = true; keepAwake(); renderFahrt();
}
function arrive(manual) {
  if (!day || day.phase !== 'fahrt') return;
  const it = currentItem();
  if (!day.arr[it.i]) day.arr[it.i] = { t: hhmm(), m: !!manual };
  day.phase = 'ort'; saveDay();
  if (navigator.vibrate) navigator.vibrate(60);
  renderOrt();
}
function next() {
  if (!day) return;
  day.idx += 1;
  if (day.idx >= tour.items.length) return finishDay();
  day.phase = 'fahrt'; saveDay(); follow = true; renderFahrt();
}
function buildRecord(d) {
  return {
    k: 'wd-day', v: 1, tour: tour.n || '', tourId, fahrer: tour.f || '', date: d.date, leistung: d.leistung, beginn: d.beginn,
    arr: tour.items.map((x) => ({ i: x.i, a: x.a, t: d.arr[x.i] ? d.arr[x.i].t : '', m: d.arr[x.i] ? d.arr[x.i].m : false }))
  };
}
let shown = null;
function finishDay() {
  const rec = buildRecord(day);
  const days = LS.get('days', []).filter((x) => !(x.date === rec.date && x.tourId === rec.tourId));
  rec.sent = false; days.push(rec);
  while (days.length > 120) days.shift();
  LS.set('days', days); LS.del('day'); day = null; releaseAwake();
  renderDone(rec);
}
function renderDone(rec) {
  shown = rec;
  show('s-done');
  $('d-sub').textContent = dayLabel(rec.date) + ' · ' + LEIST[rec.leistung];
  const list = $('d-list'); list.innerHTML = '';
  const row = (k, v) => { const r = document.createElement('div'); const a = document.createElement('span'); a.textContent = k; const b = document.createElement('span'); b.className = 'v'; b.textContent = v; r.append(a, b); list.append(r); };
  row('Beginn', rec.beginn);
  rec.arr.forEach((x) => row(x.a, x.t || '–'));
}
function fileFor(rec) {
  // .txt statt .json: Android (Chrome) erlaubt das Teilen von .json-Dateien nicht
  const name = ('Winterdienst_' + rec.date + (rec.fahrer ? '_' + rec.fahrer : '')).replace(/[^\wäöüÄÖÜß.-]+/g, '_') + '.txt';
  const clean = Object.assign({}, rec); delete clean.sent;
  return new File([JSON.stringify(clean, null, 1)], name, { type: 'text/plain' });
}
async function sendRec(rec) {
  const f = fileFor(rec);
  try {
    if (navigator.canShare && navigator.canShare({ files: [f] })) {
      await navigator.share({ files: [f], title: 'Winterdienst ' + rec.date });
    } else if (navigator.share) {
      await navigator.share({ title: f.name, text: await f.text() }); // Notlösung: als Text teilen
    } else {
      const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; document.body.append(a); a.click(); a.remove();
    }
    const days = LS.get('days', []); days.forEach((x) => { if (x.date === rec.date && x.tourId === rec.tourId) x.sent = true; }); LS.set('days', days);
    return true;
  } catch (e) { if (e && e.name !== 'AbortError') toast('Senden nicht möglich'); return false; }
}

/* ---------- Bildschirm an lassen ---------- */
async function keepAwake() { try { if ('wakeLock' in navigator && day) wake = await navigator.wakeLock.request('screen'); } catch (e) {} }
function releaseAwake() { try { wake && wake.release(); } catch (e) {} wake = null; }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && day) keepAwake(); });

/* ---------- Offline-Karte vorladen ---------- */
function tileXY(lat, lng, z) { const n = 2 ** z; const x = Math.floor((lng + 180) / 360 * n); const r = lat * Math.PI / 180; const y = Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n); return [x, y]; }
function tilesBBox(s, w, n, e, z, set) { const [x0, y0] = tileXY(n, w, z), [x1, y1] = tileXY(s, e, z); for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) set.add(z + '/' + x + '/' + y); }
function tileList() {
  const set = new Set();
  const areas = [tour.s.p].concat(tour.items.map((x) => x.p));
  tour.items.forEach((x) => (x.g || []).forEach((g) => g.c.forEach((c) => areas.push(c))));
  areas.forEach((p) => {
    const dLat = 180 / 111320, dLng = 180 / (111320 * Math.cos(p[0] * Math.PI / 180));
    for (let z = 15; z <= 19; z++) tilesBBox(p[0] - dLat, p[1] - dLng, p[0] + dLat, p[1] + dLng, z, set);
  });
  (routes && routes.legs || []).forEach((leg) => {
    if (!leg) return;
    leg.c.forEach((c, i) => {
      if (i % 2) return;
      for (let z = 13; z <= 17; z++) { const [x, y] = tileXY(c[0], c[1], z); set.add(z + '/' + x + '/' + y); }
      const [x, y] = tileXY(c[0], c[1], 16);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) set.add('16/' + (x + dx) + '/' + (y + dy));
    });
  });
  const urls = [];
  set.forEach((k) => { const [z, x, y] = k.split('/'); [DOP, LBL].forEach((t) => urls.push(t.replace('{z}', z).replace('{x}', x).replace('{y}', y))); });
  return urls;
}
let prefetching = false;
async function prepareOffline(force) {
  if (!tour || prefetching || !navigator.onLine || !('caches' in window)) return;
  if (!force && LS.get('prefetched') === tourId) return;
  prefetching = true;
  const box = $('prefetch'), bar = $('prefetch-bar'), txt = $('prefetch-txt');
  box.style.display = 'flex'; txt.textContent = 'Route wird berechnet …'; bar.style.width = '0';
  try {
    await loadRoutes();
    const urls = tileList(); const cache = await caches.open(TILE_CACHE);
    let done = 0, fail = 0, i = 0;
    txt.textContent = 'Karte wird für offline geladen …';
    async function worker() {
      while (i < urls.length) {
        const u = urls[i++];
        try {
          if (!(await cache.match(u))) {
            let r; try { r = await fetch(u, { mode: 'cors' }); } catch (e) { r = await fetch(u, { mode: 'no-cors' }); }
            if (r.ok || r.type === 'opaque') await cache.put(u, r); else fail++;
          }
        } catch (e) { fail++; }
        done++; if (done % 10 === 0 || done === urls.length) bar.style.width = Math.round(done / urls.length * 100) + '%';
      }
    }
    await Promise.all(Array.from({ length: 6 }, worker));
    if (fail < urls.length * 0.05) LS.set('prefetched', tourId);
    txt.textContent = fail ? 'Offline-Karte geladen (' + fail + ' Kacheln fehlen)' : 'Offline-Karte bereit';
    setTimeout(() => { box.style.display = 'none'; }, 2500);
  } catch (e) {
    txt.textContent = 'Offline-Karte konnte nicht geladen werden';
    setTimeout(() => { box.style.display = 'none'; }, 3500);
  }
  prefetching = false;
  if (cur === 's-fahrt') { drawRoute(); updateNav(); }
}

/* ---------- Menü ---------- */
function renderMenu() {
  show('s-menu');
  const days = LS.get('days', []).slice().reverse();
  const box = $('m-days'); box.innerHTML = '';
  if (!days.length) { const r = document.createElement('div'); r.innerHTML = '<span class="v">Noch keine Tage</span>'; box.append(r); }
  days.slice(0, 40).forEach((d) => {
    const r = document.createElement('div'); r.style.alignItems = 'center';
    const a = document.createElement('span'); a.textContent = dayLabel(d.date) + ' · ' + (d.leistung === 's' ? 'Streuen' : 'R+S');
    const b = document.createElement('button'); b.className = 'btn'; b.style.cssText = 'width:auto;height:32px;padding:0 14px;font-size:15px;border-radius:16px;' + (d.sent ? '' : 'background:#0A84FF');
    b.textContent = d.sent ? 'Erneut senden' : 'Senden';
    b.onclick = async () => { if (await sendRec(d)) renderMenu(); };
    r.append(a, b); box.append(r);
  });
  const info = $('m-info'); info.innerHTML = '';
  const row = (k, v) => { const r = document.createElement('div'); const a = document.createElement('span'); a.textContent = k; const b = document.createElement('span'); b.className = 'v'; b.textContent = v; r.append(a, b); info.append(r); };
  if (tour) { row('Tour', tour.n || '–'); row('Fahrer', tour.f || '–'); row('Adressen', String(tour.items.length)); row('Offline-Karte', LS.get('prefetched') === tourId ? 'bereit' : 'nicht geladen'); }
}

/* ---------- Bedienung ---------- */
$('go-rs').onclick = () => startDay('rs');
$('go-s').onclick = () => startDay('s');
$('arrive').onclick = () => arrive(true);
$('next').onclick = () => next();
$('send').onclick = async () => { if (shown && await sendRec(shown)) { toast('Gesendet'); render(); } };
$('d-close').onclick = () => render();
$('menu-open').onclick = () => renderMenu();
$('menu-close').onclick = () => render();
$('m-prefetch').onclick = () => { render(); prepareOffline(true); };
async function loadFromInput(inp) { const t = extractT(inp.value.trim()); if (!t) { toast('Kein gültiger Link'); return; } if (await importFromString(t)) { inp.value = ''; render(); } }
$('m-load').onclick = () => loadFromInput($('m-link'));
$('e-load').onclick = () => loadFromInput($('e-link'));
window.addEventListener('online', () => prepareOffline());
window.addEventListener('resize', () => { if (cur === 's-ort' && day) renderOrt(); });

/* ---------- Start ---------- */
(async function init() {
  if ('serviceWorker' in navigator) { try { await navigator.serviceWorker.register('sw.js'); } catch (e) {} }
  const t = extractT(location.href);
  if (t) await importFromString(t, true); // Link bleibt in der Adresse, damit „Zum Home-Bildschirm“ ihn übernimmt
  render();
  startGPS();
  if (day) keepAwake();
  prepareOffline();
})();
