'use strict';
/* Winterdienst – Handy-App (PWA). Alle Daten bleiben lokal auf dem Gerät. */

const DOP = 'https://wmtsod1.bayernwolke.de/wmts/by_dop/smerc/{z}/{x}/{y}';
const LBL = 'https://wmtsod1.bayernwolke.de/wmts/by_label/smerc/{z}/{x}/{y}';
const ATTR = 'Luftbild: © Bayerische Vermessungsverwaltung · Route: © OSRM, OpenStreetMap';
const OSRM = 'https://router.project-osrm.org/route/v1/driving/';
const TILE_CACHE = 'wd-tiles';
/* Erkennung */
const R_DEFAULT = 20;      // Ankunftsradius um Fläche/Pin (m), in der Verwaltung je Adresse änderbar
const R_END = 30;          // Radius Endpunkt
const ACC_ARRIVE = 35;     // max. GPS-Ungenauigkeit für Ankunft
const ACC_SWITCH = 20;     // max. GPS-Ungenauigkeit für automatischen Wechsel
const DWELL_ARRIVE = 4000; // so lange im Radius, bis „angekommen“
const DWELL_NEXT = 15000;  // so lange bei der nächsten Adresse, bis automatisch gewechselt wird
const DWELL_LEAVE = 20000; // so lange weg vom Objekt, bis automatisch „weiter“
const LEAVE_M = 50;        // ab dieser Entfernung (zusätzlich zum Radius) gilt das Objekt als verlassen
const HOLD_AFTER_UNDO = 90000;
const OFFROUTE_M = 90;

/* ---------- Hilfen ---------- */
const $ = (id) => document.getElementById(id);
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { toast('Speicher voll – bitte Tage senden'); } },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} }
};
const pad = (n) => String(n).padStart(2, '0');
const hhmm = (d = new Date()) => { d = d instanceof Date ? d : new Date(d); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const ymd = (d = new Date()) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const WD = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
function dayLabel(s) { const [y, m, d] = s.split('-').map(Number); const dt = new Date(y, m - 1, d); return WD[dt.getDay()] + ', ' + pad(d) + '.' + pad(m) + '.'; }
const LEIST = { rs: 'Räumen & streuen', s: 'Nur streuen' };
function fmtDist(m) { if (m == null || !isFinite(m)) return ''; if (m < 1000) return (Math.round(m / 10) * 10) + ' m'; return (m / 1000).toFixed(1).replace('.', ',') + ' km'; }
function hav(a, b) { const R = 6371000, r = Math.PI / 180; const dLa = (b[0] - a[0]) * r, dLo = (b[1] - a[1]) * r; const s = Math.sin(dLa / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(s)); }
function segDist(p, a, b) {
  const k = Math.cos(p[0] * Math.PI / 180) * 111320, kl = 110540;
  const ax = (a[1] - p[1]) * k, ay = (a[0] - p[0]) * kl, bx = (b[1] - p[1]) * k, by = (b[0] - p[0]) * kl;
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  let t = L ? -(ax * dx + ay * dy) / L : 0; t = Math.max(0, Math.min(1, t));
  return Math.hypot(ax + t * dx, ay + t * dy);
}
function lineDist(p, c) { let m = Infinity; for (let i = 1; i < c.length; i++) m = Math.min(m, segDist(p, c[i - 1], c[i])); return m; }
function inPoly(p, c) { let ins = false; for (let i = 0, j = c.length - 1; i < c.length; j = i++) { const yi = c[i][0], xi = c[i][1], yj = c[j][0], xj = c[j][1]; if (((yi > p[0]) !== (yj > p[0])) && (p[1] < (xj - xi) * (p[0] - yi) / (yj - yi) + xi)) ins = !ins; } return ins; }
/* Abstand zu einem Objekt: 0 wenn in einer Fläche, sonst nächster Punkt von Fläche, Linie oder Pin */
function distTo(it, p) {
  let d = hav(p, it.p);
  (it.g || []).forEach((g) => {
    if (g.t === 'p') { if (inPoly(p, g.c)) d = 0; else d = Math.min(d, lineDist(p, g.c.concat([g.c[0]]))); }
    else d = Math.min(d, g.c.length > 1 ? lineDist(p, g.c) : hav(p, g.c[0]));
  });
  return d;
}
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
  if (id === LS.get('tourId')) return true;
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
let routes = LS.get('routes', null); // {id, legs:{"lat,lng>lat,lng": leg|null}}
if (routes && (routes.id !== tourId || Array.isArray(routes.legs))) routes = null;
let day = LS.get('day', null);
// day = {date, leistung, beginn, list:[Index in tour.items], idx, phase:'fahrt'|'ort'|'ende', arr:{id:{t,m,skip}}, ende, hold}
let pos = null;
let navStep = 1, follow = true, followT, lastReroute = 0, wake = null, liveLeg = null;
let cand = null; // {type, since}
let undoSnap = null, undoT;

/* ---------- Karte ---------- */
const map = L.map('map', { zoomControl: false, attributionControl: true, maxZoom: 20 });
map.attributionControl.setPrefix(false);
L.tileLayer(DOP, { maxNativeZoom: 19, maxZoom: 20, attribution: ATTR }).addTo(map);
L.tileLayer(LBL, { maxNativeZoom: 19, maxZoom: 20 }).addTo(map);
const gShapes = L.layerGroup().addTo(map);
const gRoute = L.layerGroup().addTo(map);
const meMarker = L.marker([0, 0], { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [18, 18] }), interactive: false, zIndexOffset: 1000 });
const destIcon = L.divIcon({ className: '', html: '<div class="dest"></div>', iconSize: [18, 18] });
const endIcon = L.divIcon({ className: '', html: '<div class="endp"></div>', iconSize: [18, 18] });
map.on('dragstart', () => { follow = false; clearTimeout(followT); followT = setTimeout(() => { follow = true; }, 15000); });
map.setView([47.69, 10.33], 14);

function drawShapes(item) {
  gShapes.clearLayers();
  if (!item) return;
  (item.g || []).forEach((s) => {
    if (s.t === 'p') L.polygon(s.c, { color: '#0EADCB', weight: 3, fillColor: '#0EADCB', fillOpacity: 0.28, interactive: false }).addTo(gShapes);
    else L.polyline(s.c, { color: '#0EADCB', weight: 9, opacity: 0.8, interactive: false }).addTo(gShapes);
  });
}
function itemBounds(item) { const pts = [item.p]; (item.g || []).forEach((s) => s.c.forEach((c) => pts.push(c))); return L.latLngBounds(pts); }
function bottomPad(id) { const el = document.querySelector('#' + id + ' .bottom'); return el ? el.offsetHeight + 30 : 200; }
function topPad(id) { const el = document.querySelector('#' + id + ' .top'); return el ? el.offsetHeight + 40 : 100; }

/* ---------- Tour-Ablauf: Hilfen ---------- */
function activeList(leistung) { return tour.items.map((x, k) => k).filter((k) => !(leistung === 's' && tour.items[k].o)); }
function curItem() { return day && day.phase !== 'ende' ? tour.items[day.list[day.idx]] : null; }
function nextItem() { return day && day.idx + 1 < day.list.length ? tour.items[day.list[day.idx + 1]] : null; }
function target() { if (!day) return null; if (day.phase === 'ende') return { a: 'Zurück zum Endpunkt', p: tour.e.p, end: true }; return curItem(); }
function fromPoint() { if (!day) return tour.s.p; if (day.phase === 'ende') return day.list.length ? tour.items[day.list[day.list.length - 1]].p : tour.s.p; return day.idx === 0 ? tour.s.p : tour.items[day.list[day.idx - 1]].p; }
const rOf = (it) => (it && it.r) || R_DEFAULT;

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
  gShapes.clearLayers(); gRoute.clearLayers();
  L.circleMarker(tour.s.p, { radius: 7, color: '#fff', weight: 2, fillColor: '#8E8E93', fillOpacity: 1, interactive: false }).addTo(gRoute);
  map.setView(pos ? pos.p : tour.s.p, 17);
}
function renderFahrt() {
  show('s-fahrt');
  const t = target();
  $('f-addr').textContent = t.a;
  $('f-hint').style.display = !t.end && (t.n || '').trim() ? 'inline-flex' : 'none';
  $('skip').style.display = t.end ? 'none' : 'block';
  navStep = 1; liveLeg = null;
  drawShapes(t.end ? null : t);
  drawRoute();
  if (pos && follow) map.setView(pos.p, 17); else fitLeg();
  updateNav();
}
function fitLeg() {
  const leg = getLeg(); const t = target();
  map.fitBounds(L.latLngBounds(leg ? leg.c : [fromPoint(), t.p]), { paddingTopLeft: [20, topPad('s-fahrt')], paddingBottomRight: [20, bottomPad('s-fahrt')], maxZoom: 18 });
}
function renderOrt(flash) {
  show('s-ort');
  const it = curItem();
  $('o-addr').textContent = it.a;
  const n = (it.n || '').trim(); const box = $('o-note');
  box.style.display = n ? 'block' : 'none'; $('o-note-txt').textContent = n;
  if (n && flash) { box.classList.remove('flash'); void box.offsetWidth; box.classList.add('flash'); }
  gRoute.clearLayers();
  drawShapes(it);
  requestAnimationFrame(() => map.fitBounds(itemBounds(it).pad(0.15), { paddingTopLeft: [10, topPad('s-ort')], paddingBottomRight: [10, bottomPad('s-ort')], maxZoom: 19 }));
}

/* ---------- Route & Navigation ---------- */
const legKey = (a, b) => a.join(',') + '>' + b.join(',');
function getLeg() {
  const t = target(); if (!t) return null;
  const k = legKey(fromPoint(), t.p);
  if (liveLeg && liveLeg.k === k) return liveLeg.leg;
  return routes && routes.legs ? routes.legs[k] || null : null;
}
function drawRoute() {
  gRoute.clearLayers();
  const t = target(); const leg = getLeg();
  if (leg) L.polyline(leg.c, { color: '#2F8FE8', weight: 7, opacity: 0.95, interactive: false }).addTo(gRoute);
  else L.polyline([pos ? pos.p : fromPoint(), t.p], { color: '#2F8FE8', weight: 4, dashArray: '8 10', interactive: false }).addTo(gRoute);
  L.marker(t.p, { icon: t.end ? endIcon : destIcon, interactive: false }).addTo(gRoute);
}
const ARROW = { straight: 0, 'slight right': 45, right: 90, 'sharp right': 135, 'sharp left': -135, left: -90, 'slight left': -45 };
function setTurnIcon(step) {
  const ico = $('turn-ico'); ico.style.transform = '';
  if (!step) { ico.innerHTML = '<path d="M12 20V5M6 11l6-6 6 6"/>'; return; }
  if (step.y === 'arrive') { ico.innerHTML = '<path d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11z"/><circle cx="12" cy="10" r="2"/>'; return; }
  if (/roundabout|rotary/.test(step.y)) { ico.innerHTML = '<circle cx="12" cy="13" r="5"/><path d="M12 8V3M9 5l3-3 3 3M12 18v4"/>'; return; }
  if (step.m === 'uturn') { ico.innerHTML = '<path d="M8 20V9a4 4 0 0 1 8 0v4M13 10l3 3 3-3"/>'; return; }
  ico.innerHTML = '<path d="M12 20V5M6 11l6-6 6 6"/>'; ico.style.transform = 'rotate(' + (ARROW[step.m] || 0) + 'deg)';
}
function stepText(s) {
  const dir = { left: 'links', right: 'rechts', 'slight left': 'leicht links', 'slight right': 'leicht rechts', 'sharp left': 'scharf links', 'sharp right': 'scharf rechts', straight: 'geradeaus', uturn: 'wenden' }[s.m] || '';
  const on = s.n ? ' auf ' + s.n : '';
  const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1);
  switch (s.y) {
    case 'arrive': return 'Ziel erreicht';
    case 'roundabout': case 'rotary': case 'roundabout turn': case 'exit roundabout': case 'exit rotary': return 'Im Kreisverkehr ' + (s.e ? s.e + '. Ausfahrt' : 'ausfahren') + on;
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
  const t = target(); const leg = getLeg(); const here = pos ? pos.p : fromPoint();
  if (!leg) {
    setTurnIcon(null);
    const d = hav(here, t.p);
    $('turn-dist').textContent = fmtDist(d); $('turn-txt').textContent = 'Luftlinie – Route ohne Netz nicht verfügbar'; $('f-dist').textContent = fmtDist(d);
    return;
  }
  const st = leg.s;
  while (pos && navStep < st.length - 1 && hav(pos.p, st[navStep].l) < 22) navStep++;
  const s = st[Math.min(navStep, st.length - 1)];
  let rest = hav(here, s.l); for (let j = navStep; j < st.length; j++) rest += st[j].d || 0;
  setTurnIcon(s);
  $('turn-dist').textContent = fmtDist(hav(here, s.l)); $('turn-txt').textContent = stepText(s); $('f-dist').textContent = fmtDist(rest);
}
function parseRoute(json) {
  const r = json && json.routes && json.routes[0]; if (!r) return null;
  const toLL = (c) => [Math.round(c[1] * 1e6) / 1e6, Math.round(c[0] * 1e6) / 1e6];
  return r.legs.map((leg) => ({
    c: leg.steps.flatMap((x) => x.geometry.coordinates.map(toLL)),
    s: leg.steps.map((x) => ({ l: toLL(x.maneuver.location), y: x.maneuver.type, m: x.maneuver.modifier || '', n: x.name || '', e: x.maneuver.exit || 0, d: Math.round(x.distance) }))
  }));
}
async function fetchRoute(a, b) {
  const res = await fetch(OSRM + a[1] + ',' + a[0] + ';' + b[1] + ',' + b[0] + '?overview=false&steps=true&geometries=geojson', { cache: 'no-store' });
  if (!res.ok) throw new Error('Route ' + res.status);
  const l = parseRoute(await res.json()); return l ? l[0] : null;
}
function allPairs() {
  const pairs = new Map();
  ['rs', 's'].forEach((le) => {
    const seq = [tour.s.p].concat(activeList(le).map((k) => tour.items[k].p));
    if (tour.e) seq.push(tour.e.p);
    for (let i = 0; i < seq.length - 1; i++) pairs.set(legKey(seq[i], seq[i + 1]), [seq[i], seq[i + 1]]);
  });
  return pairs;
}
async function loadRoutes() {
  if (!tour) return;
  if (!routes || routes.id !== tourId) routes = { id: tourId, legs: {} };
  for (const [k, [a, b]] of allPairs()) {
    if (routes.legs[k]) continue;
    try { routes.legs[k] = await fetchRoute(a, b); } catch (e) { routes.legs[k] = null; }
  }
  LS.set('routes', routes);
}
async function maybeReroute() {
  if (!pos || !day || cur !== 's-fahrt' || !navigator.onLine) return;
  const leg = getLeg(); const off = leg ? lineDist(pos.p, leg.c) : Infinity;
  if (off < OFFROUTE_M || Date.now() - lastReroute < 30000) return;
  lastReroute = Date.now();
  try {
    const t = target(); const l = await fetchRoute(pos.p, t.p);
    if (l) { liveLeg = { k: legKey(fromPoint(), t.p), leg: l }; navStep = 1; drawRoute(); updateNav(); }
  } catch (e) {}
}

/* ---------- GPS & automatische Erkennung ---------- */
function onPos(p) {
  pos = { p: [p.coords.latitude, p.coords.longitude], acc: p.coords.accuracy, ts: Date.now() };
  meMarker.setLatLng(pos.p); if (!map.hasLayer(meMarker)) meMarker.addTo(map);
  if (cur === 's-start' && follow) map.setView(pos.p, Math.max(map.getZoom(), 16), { animate: false });
  if (cur === 's-fahrt' && follow) map.setView(pos.p, Math.max(map.getZoom(), 17), { animate: true });
  if (cur === 's-fahrt') { updateNav(); maybeReroute(); }
  detect();
}
/* Bedingung muss eine Zeit lang durchgehend erfüllt sein (filtert GPS-Sprünge) */
function hold(type, ok, ms) {
  if (!ok) { if (cand && cand.type === type) cand = null; return null; }
  const now = Date.now();
  if (!cand || cand.type !== type) { cand = { type, since: Math.min(now, pos.ts) }; return null; }
  return now - cand.since >= ms ? cand.since : null;
}
function detect() {
  if (!pos || !day || Date.now() - pos.ts > 15000) return; // nur mit frischem Standort
  if (day.hold && Date.now() < day.hold) return;
  if (day.phase === 'fahrt' || day.phase === 'ende') {
    const t = target(); if (!t) return;
    const d = t.end ? hav(pos.p, t.p) : distTo(t, pos.p);
    const since = hold('arrive', pos.acc <= ACC_ARRIVE && d <= (t.end ? R_END : rOf(t)), DWELL_ARRIVE);
    if (since) { cand = null; t.end ? finishDay(hhmm(since)) : arrive(false, since); }
    return;
  }
  if (day.phase === 'ort') {
    const c = curItem(); const n = nextItem();
    const dC = distTo(c, pos.p);
    // 1) direkt bei der nächsten Adresse (z. B. Nachbarhaus über Fußweg) – nur wenn nicht mehr in der aktuellen Fläche
    if (n) {
      const dN = distTo(n, pos.p);
      const since = hold('next', pos.acc <= ACC_SWITCH && dC > 0 && dN <= rOf(n) && dN < dC, DWELL_NEXT);
      if (since) { cand = null; autoNext(true, since); return; }
      if (cand && cand.type === 'next') return;
    }
    // 2) Objekt verlassen -> weiter zur nächsten Fahrt
    const since2 = hold('leave', pos.acc <= 30 && dC > rOf(c) + LEAVE_M, DWELL_LEAVE);
    if (since2) { cand = null; autoNext(false, since2); }
  }
}
function startGPS() {
  if (!('geolocation' in navigator)) { toast('Kein GPS verfügbar – Ankunft bitte per Knopf'); return; }
  navigator.geolocation.watchPosition(onPos, (e) => { if (e.code === 1) toast('Standort nicht erlaubt – Ankunft bitte per Knopf'); }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
}

/* ---------- Ablauf ---------- */
function saveDay() { LS.set('day', day); }
function startDay(leistung) {
  const list = activeList(leistung);
  if (!list.length) { toast('Für diese Auswahl sind keine Adressen in der Tour'); return; }
  day = { date: ymd(), leistung, beginn: hhmm(), list, idx: 0, phase: 'fahrt', arr: {}, ende: '' };
  cand = null; saveDay(); follow = true; keepAwake(); renderFahrt();
}
function arrive(manual, since) {
  if (!day || day.phase !== 'fahrt') return;
  const it = curItem();
  if (!day.arr[it.i]) day.arr[it.i] = { t: hhmm(since || new Date()), m: !!manual };
  day.phase = 'ort'; saveDay();
  if (navigator.vibrate) navigator.vibrate((it.n || '').trim() ? [120, 80, 120] : 60);
  renderOrt(true);
}
function goNext() { // zur nächsten Adresse fahren bzw. zum Ende
  day.idx += 1;
  if (day.idx >= day.list.length) {
    if (tour.e) { day.phase = 'ende'; day.idx = day.list.length; saveDay(); follow = true; renderFahrt(); }
    else finishDay('');
    return;
  }
  day.phase = 'fahrt'; saveDay(); follow = true; renderFahrt();
}
function snapshot() { undoSnap = JSON.stringify(day); }
function offerUndo(text) {
  $('undo-txt').textContent = text; $('undo').classList.add('on');
  clearTimeout(undoT); undoT = setTimeout(() => { $('undo').classList.remove('on'); undoSnap = null; }, 15000);
}
function autoNext(atNext, since) {
  if (!day || day.phase !== 'ort') return;
  snapshot();
  const n = nextItem();
  goNext();
  if (atNext && n && day.phase === 'fahrt') arrive(false, since);
  offerUndo(atNext && n ? 'Weiter bei ' + n.a : (n ? 'Weiter zu ' + n.a : 'Weiter zum Ende'));
  if (navigator.vibrate) navigator.vibrate(40);
}
$('undo-btn').onclick = () => {
  if (!undoSnap) return;
  if (!day) { // Tour wurde schon abgeschlossen -> letzten gespeicherten Tag zurücknehmen
    const prev = JSON.parse(undoSnap); const days = LS.get('days', []).filter((x) => !(x.date === prev.date && x.tourId === tourId)); LS.set('days', days);
  }
  day = JSON.parse(undoSnap); day.hold = Date.now() + HOLD_AFTER_UNDO; undoSnap = null; cand = null;
  saveDay(); keepAwake(); $('undo').classList.remove('on'); render();
};
function skipCurrent(reason) {
  const it = curItem(); if (!it) return;
  day.arr[it.i] = { t: '', skip: reason, m: true };
  closeSkip(); goNext();
}
function buildRecord(d, ende) {
  const items = d.list.map((k) => tour.items[k]);
  return {
    k: 'wd-day', v: 2, tour: tour.n || '', tourId, fahrer: tour.f || '', date: d.date, leistung: d.leistung, beginn: d.beginn, ende: ende || '',
    endeOrt: tour.e ? (tour.e.a || '') : '',
    arr: items.map((x) => { const a = d.arr[x.i] || {}; return { i: x.i, a: x.a, t: a.t || '', m: !!a.m, skip: a.skip || '' }; })
  };
}
let shown = null;
function finishDay(ende) {
  if (!day) return;
  const rec = buildRecord(day, ende);
  const days = LS.get('days', []).filter((x) => !(x.date === rec.date && x.tourId === rec.tourId));
  rec.sent = false; days.push(rec); while (days.length > 120) days.shift();
  LS.set('days', days); LS.del('day'); day = null; releaseAwake();
  renderDone(rec);
}
function renderDone(rec) {
  shown = rec; show('s-done');
  $('d-sub').textContent = dayLabel(rec.date) + ' · ' + LEIST[rec.leistung];
  const list = $('d-list'); list.innerHTML = '';
  const row = (k, v) => { const r = document.createElement('div'); const a = document.createElement('span'); a.textContent = k; const b = document.createElement('span'); b.className = 'v'; b.textContent = v; r.append(a, b); list.append(r); };
  row('Beginn', rec.beginn);
  rec.arr.forEach((x) => row(x.a, x.skip ? 'ausgelassen' : (x.t || '–')));
  if (rec.endeOrt) row('Ende', rec.ende || '–');
}
function fileFor(rec) {
  const name = ('Winterdienst_' + rec.date + (rec.fahrer ? '_' + rec.fahrer : '')).replace(/[^\wäöüÄÖÜß.-]+/g, '_') + '.txt';
  const clean = Object.assign({}, rec); delete clean.sent;
  return new File([JSON.stringify(clean, null, 1)], name, { type: 'text/plain' });
}
async function sendRec(rec) {
  const f = fileFor(rec);
  try {
    if (navigator.canShare && navigator.canShare({ files: [f] })) await navigator.share({ files: [f], title: 'Winterdienst ' + rec.date });
    else if (navigator.share) await navigator.share({ title: f.name, text: await f.text() });
    else { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; document.body.append(a); a.click(); a.remove(); }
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
  const areas = [tour.s.p].concat(tour.items.map((x) => x.p)); if (tour.e) areas.push(tour.e.p);
  tour.items.forEach((x) => (x.g || []).forEach((g) => g.c.forEach((c) => areas.push(c))));
  areas.forEach((p) => {
    const dLat = 180 / 111320, dLng = 180 / (111320 * Math.cos(p[0] * Math.PI / 180));
    for (let z = 15; z <= 19; z++) tilesBBox(p[0] - dLat, p[1] - dLng, p[0] + dLat, p[1] + dLng, z, set);
  });
  Object.values(routes && routes.legs || {}).forEach((leg) => {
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
  if (!force && LS.get('prefetched') === tourId && routes) return;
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
    const b = document.createElement('button'); b.className = 'btn' + (d.sent ? '' : ' primary'); b.style.cssText = 'width:auto;height:36px;padding:0 14px;font-size:15px;border-radius:18px';
    b.textContent = d.sent ? 'Erneut senden' : 'Senden';
    b.onclick = async () => { if (await sendRec(d)) renderMenu(); };
    r.append(a, b); box.append(r);
  });
  const info = $('m-info'); info.innerHTML = '';
  const row = (k, v) => { const r = document.createElement('div'); const a = document.createElement('span'); a.textContent = k; const b = document.createElement('span'); b.className = 'v'; b.textContent = v; r.append(a, b); info.append(r); };
  if (tour) { row('Tour', tour.n || '–'); row('Fahrer', tour.f || '–'); row('Adressen', String(tour.items.length)); row('Ende', tour.e ? tour.e.a : '–'); row('Offline-Karte', LS.get('prefetched') === tourId ? 'bereit' : 'nicht geladen'); }
  $('m-abort').style.display = day ? 'block' : 'none';
}

/* ---------- Auslassen ---------- */
function openSkip() { const it = curItem(); if (!it) return; $('skip-addr').textContent = it.a; $('dim').classList.add('on'); $('skip-sheet').classList.add('on'); }
function closeSkip() { $('dim').classList.remove('on'); $('skip-sheet').classList.remove('on'); }
document.querySelectorAll('#skip-sheet [data-r]').forEach((b) => { b.onclick = () => skipCurrent(b.dataset.r); });
$('skip').onclick = openSkip; $('skip-cancel').onclick = closeSkip; $('dim').onclick = closeSkip;

/* ---------- Bedienung ---------- */
$('go-rs').onclick = () => startDay('rs');
$('go-s').onclick = () => startDay('s');
$('arrive').onclick = () => { if (day && day.phase === 'ende') finishDay(hhmm()); else arrive(true); };
$('next').onclick = () => { if (day) { cand = null; day.hold = 0; goNext(); } };
$('send').onclick = async () => { if (shown && await sendRec(shown)) { toast('Gesendet'); render(); } };
$('d-close').onclick = () => render();
$('menu-open').onclick = () => renderMenu();
$('menu-open2').onclick = () => renderMenu();
$('menu-close').onclick = () => render();
$('m-prefetch').onclick = () => { render(); prepareOffline(true); };
$('m-abort').onclick = () => { if (confirm('Laufende Tour wirklich abbrechen? Bisherige Zeiten werden als Tag gespeichert.')) { finishDay(''); } };
async function loadFromInput(inp) { const t = extractT(inp.value.trim()); if (!t) { toast('Kein gültiger Link'); return; } if (await importFromString(t)) { inp.value = ''; render(); } }
$('m-load').onclick = () => loadFromInput($('m-link'));
$('e-load').onclick = () => loadFromInput($('e-link'));
window.addEventListener('online', () => prepareOffline());
window.addEventListener('resize', () => { if (cur === 's-ort' && day) renderOrt(false); });

/* ---------- Start ---------- */
(async function init() {
  if ('serviceWorker' in navigator) { try { await navigator.serviceWorker.register('sw.js'); } catch (e) {} }
  const t = extractT(location.href);
  if (t) await importFromString(t, true);
  if (day && !day.list) { LS.del('day'); day = null; } // alter Zwischenstand aus Vorversion
  render();
  startGPS();
  setInterval(detect, 2000); // Wartezeiten auch prüfen, wenn das GPS selten meldet (Stillstand)
  if (day) keepAwake();
  prepareOffline();
})();
