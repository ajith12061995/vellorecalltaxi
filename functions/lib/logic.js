// Pure decision logic for the Cloud Functions (no Firebase imports), unit-tested in test/logic.test.js.
const n = v => { const x = +v; return isFinite(x) && x > 0 ? x : 0; };
const MIN = 60e3;

// Commission for a finished booking: on the trip amount only (tip, toll, parking, permit are not charged)
// The trip amount is never taken below the booked fare: the apps' final bill can only add to the booked fare
// (waiting, extra km / hours), so a lower one means a modified driver app.
function commissionFor(b, pct) {
  const told = b && b.fx && b.fx.trip != null ? n(b.fx.trip) : (b && b.fareFinal != null ? n(b.fareFinal) : n(b && b.fare));
  const trip = Math.max(told, n(b && b.fare));
  return { trip, comm: Math.round(trip * n(pct) / 100) };
}

// Ledger entry + how much the wallet still has to move (if the driver app already took some commission)
// Server mode: the server takes the whole commission. What the booking says the app took is NOT trusted
// (a modified app could claim it took commission without doing so); in server mode the security rules stop
// drivers from changing their own wallet, so nothing was taken on the phone.
function settle(b, pct, serverComm, subOn) {
  const { trip } = commissionFor(b, pct);
  const comm = subOn ? 0 : commissionFor(b, pct).comm;   // a driver on a subscription pays no commission
  const claimed = b.commLocal ? n(b.comm) : 0;          // what the driver app says it took (app mode only)
  const walletDelta = serverComm ? -comm : 0;
  return { trip, comm, taken: serverComm ? 0 : claimed, walletDelta, mismatch: !serverComm && !!b.commLocal && n(b.comm) !== comm };
}

// Housekeeping decisions for one booking at time `now`
function housekeeping(b, now) {
  if (!b) return null;
  const when = n(b.when), created = b.createdAt && b.createdAt.toMillis ? b.createdAt.toMillis() : when;
  if (b.status === 'scheduled' && !b.driverPhone && (b.kind === 'schedule' || b.kind === 'ride') && when - now <= 30 * MIN)
    return { status: 'searching', dispatchedBy: 'server' };
  if (b.status === 'searching' && !b.dispatch &&
      ((b.kind === 'ride' && now - created > 15 * MIN) || (b.kind === 'schedule' && now - when > 15 * MIN)))
    return { status: 'cancelled', cancelReason: 'nodriver', cancelledBy: 'server' };
  return null;
}

// km covered by the base fare (= core/fare.js inclKm): office fares[id].incl, else 1.5 km (auto: Government 1.8 km)
const inclKm = f => { const x = +(f && f.incl); return isFinite(x) && x > 0 && x <= 10 ? x : 1.5; };
// Expected local fare from office prices; flag bookings that look tampered (far below the price list)
function fareLooksWrong(b, fares) {
  if (!b || b.src !== 'app' || (b.kind && b.kind !== 'ride' && b.kind !== 'schedule')) return false;
  const f = b.veh === 'auto' ? AUTO_GOVT : fares && fares[b.veh]; if (!f) return false;
  const expected = n(f.base) + n(f.per) * Math.max(0, n(b.km) - inclKm(f));
  return expected > 0 && n(b.fare) < expected * 0.6;
}

// A live position older than 10 minutes means the app is closed or offline: mark the driver not available
const liveStale = (l, now) => !!l && l.online === true && (!l.updatedAt || now - l.updatedAt.toMillis() > 10 * MIN);

// Customer push: which message (if any) a booking change deserves. Phone bookings (no customerUid) get none.
function custPush(before, after, lang) {
  if (!after || !after.customerUid) return null;
  const b = before || {}, ta = lang !== 'en', who = [after.driverName, after.plate].filter(Boolean).join(' · ');
  const m = (t, e, bt, be) => ({ title: ta ? t : e, body: ta ? bt : be, kind: '' });
  let r = null;
  if (after.status === 'assigned' && b.status !== 'assigned') r = { ...m('🚕 Driver கிடைச்சாச்சு', '🚕 Driver found', `${who} உங்க ride-ஐ ஏற்றுக்கிட்டார்`, `${who} accepted your ride`), kind: 'assigned' };
  else if (after.arrivedAt && !b.arrivedAt && after.status === 'assigned') r = { ...m('📍 Driver வந்துட்டார்', '📍 Driver has arrived', `${who} pickup இடத்துல காத்திருக்கார். PIN-ஐ driver-கிட்ட சொல்லுங்க`, `${who} is waiting at the pickup. Tell the driver your PIN`), kind: 'arrived' };
  else if (after.status === 'ontrip' && b.status !== 'ontrip') r = { ...m('▶️ Trip ஆரம்பம்', '▶️ Trip started', 'பாதுகாப்பான பயணம்! Live-ஆ app-ல பார்க்கலாம்', 'Have a safe ride! Follow it live in the app'), kind: 'ontrip' };
  else if (after.status === 'done' && b.status !== 'done') { const f = after.fareFinal || after.fare; r = { ...m('✅ Trip முடிஞ்சது', '✅ Trip completed', `மொத்தம் ₹${f}. நன்றி! Driver-க்கு rating கொடுங்க`, `Total ₹${f}. Thank you! Please rate your driver`), kind: 'done' }; }
  else if (after.status === 'searching' && b.status === 'assigned' && after.reassigned) r = { ...m('🔄 வேற driver தேடுறோம்', '🔄 Finding you another driver',
    after.reassigned.why === 'phoneoff' ? 'உங்க driver-ஓட phone switch off ஆயிடுச்சு. உடனே வேற driver-ஐ தேடுறோம்.' : 'உங்க driver-ஐ தொடர்பு கொள்ள முடியல. உடனே வேற driver-ஐ தேடுறோம்.',
    after.reassigned.why === 'phoneoff' ? 'Your driver\'s phone switched off. We are finding another driver now.' : 'We could not reach your driver. We are finding another driver now.'), kind: 'reassigned' };
  else if (after.status === 'cancelled' && b.status !== 'cancelled' && !/^(customer|nodriver)$/.test(after.cancelReason || '')) r = { ...m('❌ Booking cancel ஆச்சு', '❌ Booking cancelled', 'மன்னிக்கவும். App-ல மறுபடி book பண்ணலாம்', 'Sorry. You can book again in the app'), kind: 'cancelled' };
  return r;
}

// ---- server fare check for app city rides (the customer app makes the quote; the server makes sure it is not too low)
// Same night rule as core/fare.js (kept in step by tests/unit/fare.test.js).
const hm = x => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(x || '')); return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : null; };
function nightPct(cfg, at) {
  if (!cfg || !cfg.on) return 0;
  const pct = Math.min(100, n(cfg.pct)), f = hm(cfg.from), t = hm(cfg.to); if (!pct || f == null || t == null || f === t) return 0;
  const m = ((Math.floor((+at + 19800000) / 60000) % 1440) + 1440) % 1440;
  return (f < t ? m >= f && m < t : m >= f || m < t) ? pct : 0;
}
// Peak hours (owner, Office → Settings → Peak; config/app.peak = {on, slots:[{from:'08:00', to:'10:00', pct:10}, …]}):
// city cars only (the auto fare is the Government's), not station fixed fares. When the night charge and a peak slot
// overlap, only the larger of the two applies — never both. Up to 4 slots, 1–50 % each.
function peakPct(cfg, at) {
  if (!cfg || !cfg.on || !Array.isArray(cfg.slots)) return 0;
  const m = ((Math.floor((+at + 19800000) / 60000) % 1440) + 1440) % 1440;
  for (const s of cfg.slots.slice(0, 4)) { const f = hm(s && s.from), t = hm(s && s.to), p = Math.min(50, n(s && s.pct));
    if (p && f != null && t != null && f !== t && (f < t ? m >= f && m < t : m >= f || m < t)) return p; }
  return 0;
}
const r5 = x => Math.round(x / 5) * 5;
const withNight = (f, pct) => pct ? r5(n(f) * (1 + pct / 100)) : n(f);
const crowKm = (a, b) => { if (!a || !b || !isFinite(a.lat) || !isFinite(a.lon) || !isFinite(b.lat) || !isFinite(b.lon)) return 0;
  const R = 6371, r = Math.PI / 180, dl = (b.lat - a.lat) * r, dn = (b.lon - a.lon) * r;
  const x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dn / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };
// Auto-rickshaw: Tamil Nadu Government fare (G.O. Ms. No. 366, 27 Oct 2026) — same numbers as core/fare.js AUTO_GOVT.
const AUTO_GOVT = { base: 50, incl: 1.8, per: 25, wait: 1, night: { on: true, from: '22:00', to: '05:00', pct: 50 } };
// Local area: Vellore town centre + 18 km (autos 25 km) — same as core/fare.js AREA; config/app.area can override.
const AREA = { lat: 12.9165, lon: 79.1325, local: 18, auto: 25 };
const autoFare = km => Math.round(AUTO_GOVT.base + AUTO_GOVT.per * Math.max(0, n(km) - AUTO_GOVT.incl));
// Is a city ride outside the local area? (pickup or drop further from the centre than allowed for this vehicle; 0.5 km slack)
function outsideArea(b, area) {
  if (!b || b.src !== 'app' || (b.kind && b.kind !== 'ride' && b.kind !== 'schedule')) return false;
  if (b.tariff && b.tariff.t && b.tariff.t !== 'local') return false;
  const a = area && +area.lat && +area.lon ? area : AREA, c = { lat: +a.lat, lon: +a.lon };
  const lim = b.veh === 'auto' ? (+(area && area.auto) > 0 ? +area.auto : AREA.auto) : (+(area && area.local) > 0 ? +area.local : AREA.local);
  const d = p => p && p.lat != null && p.lon != null ? crowKm(c, { lat: +p.lat, lon: +p.lon }) : 0;
  return Math.max(d(b.from), d(b.to)) > lim + 0.5;
}
// Returns null when the fare is fine, else the corrected booking fields.
//  - km can't be shorter than the straight line × 1.2 (the app's road km is always ≥ straight line × 1.25)
//  - the night charge counts only when it applies now AND 15 minutes ago (a quote can be a few minutes old)
//  - ₹5 is allowed for rounding; a fare at or above the price is never changed (never over-charges)
// Station fixed fares: same rule as core/fare.js stFare (tests/unit/fare.test.js keeps them in step)
const ST_R = 0.6;
function stFare(list, veh, from, to) {
  if (!Array.isArray(list) || !from || !to || ![from.lat, from.lon, to.lat, to.lon].every(x => x != null && x !== '' && isFinite(+x))) return null;
  const near = (p, q) => !!q && isFinite(+q.lat) && isFinite(+q.lon) && crowKm({ lat: +p.lat, lon: +p.lon }, { lat: +q.lat, lon: +q.lon }) <= ST_R;
  for (const e of list) {
    if (!e || e.veh !== veh || !(n(e.fare) > 0)) continue;
    if ((near(from, e.a) && near(to, e.b)) || (e.both && near(from, e.b) && near(to, e.a))) return Math.round(n(e.fare));
  }
  return null;
}
// the fixed station fare for this app city ride (null = none)
const stFareOf = (b, c) => b && b.src === 'app' && (!b.kind || b.kind === 'ride' || b.kind === 'schedule') && !(b.tariff && b.tariff.t && b.tariff.t !== 'local')
  ? stFare(c && c.grow && c.grow.stf, b.veh, b.from, b.to) : null;
function fareCheck(b, c, now) {
  if (!b || b.src !== 'app') return null;
  if (b.kind === 'rental' || (b.tariff && b.tariff.t === 'rent')) return rentCheck(b, c);
  if (b.kind === 'outstation' || (b.tariff && b.tariff.t === 'out')) return outCheck(b, c);
  if (b.kind && b.kind !== 'ride' && b.kind !== 'schedule') return null;
  if (b.tariff && b.tariff.t && b.tariff.t !== 'local') return null;
  const st = stFareOf(b, c);
  if (st != null) return n(b.fare) >= st - 5 ? null : { fare: st, km: n(b.km), was: n(b.fare), wasKm: n(b.km), night: 0, nightAmt: 0 };
  const isAuto = b.veh === 'auto';
  const f = c && c.fares && c.fares[b.veh]; if (!isAuto && (!f || !(n(f.base) > 0))) return null;
  const minKm = crowKm(b.from, b.to) * 1.2, km = Math.max(n(b.km), minKm);
  const base = isAuto ? autoFare(km) : r5(n(f.base) + n(f.per) * Math.max(0, km - inclKm(f)));
  const at = b.kind === 'schedule' && n(b.when) ? n(b.when) : now, nc = isAuto ? AUTO_GOVT.night : c && c.night;
  const sur = t => isAuto ? nightPct(nc, t) : Math.max(nightPct(nc, t), peakPct(c && c.peak, t));   // night or peak, the larger (= core/fare.js surFor)
  const np = Math.min(sur(at), sur(at - 15 * MIN));
  const want = isAuto ? (np ? Math.round(base * (1 + np / 100)) : base) : withNight(base, np);
  if (n(b.fare) >= want - 5) return null;
  return { fare: want, km: Math.round(km * 10) / 10, was: n(b.fare), wasKm: n(b.km), night: np, nightAmt: want - base };
}

// ---- server check for app RENTAL and OUTSTATION bookings. Same price tables and rules as the customer app
// (index.html RENT/XKM/XHR/ORATE…/rentPrice/oDays/oQuote + applyTariff; tests/unit/fare.test.js keeps them in step).
// The owner's prices in config/app.rent / config/app.out win over these defaults, exactly like the app.
const RANCH = [1, 2, 4, 8, 12], PKG_H = [1, 2, 3, 4, 5, 6, 8, 10, 12];
const RENT0 = { auto: [199, 379, null, null, null], mini: [299, 549, 999, 1799, 2599], sedan: [349, 649, 1149, 2099, 2999], suv: [499, 899, 1599, 2799, 3999], psuv: [699, 1199, 2099, 3599, 4999], trav: [null, null, 2499, 3999, 5499] };
const XKM0 = { auto: 14, mini: 12, sedan: 13, suv: 17, psuv: 21, trav: 24 }, XHR0 = { auto: 120, mini: 150, sedan: 170, suv: 230, psuv: 290, trav: 350 };
const ORATE0 = { mini: 11, sedan: 12, suv: 16, psuv: 20, trav: 22 }, OBATA0 = { mini: 300, sedan: 300, suv: 350, psuv: 400, trav: 500 };
const OUT0 = { min1: 80, mind: 250, daykm: 400, longKm: 400, longPct: 0 };
// Outstation categories (= core/fare.js OUTCAT/outCat/catBata): A up to cat.a km = round trip only, billed up + down km
// with no per-day minimum; B up to cat.b km; C beyond. cb[cat][veh] = allowance per day for that category (0 = normal).
const OUTCAT = { a: 100, b: 150 };
const outCat = (km, cat) => { const c = cat || {}, a = +c.a > 0 ? +c.a : OUTCAT.a, b = Math.max(+c.b > 0 ? +c.b : OUTCAT.b, a); return n(km) <= a ? 'A' : n(km) <= b ? 'B' : 'C'; };
const catBata = (cb, cat, id, dflt) => { const x = cb && cb[cat] && +cb[cat][id]; return x > 0 ? x : n(dflt); };
// Category-A round trip: hours in the price by up + down km, ₹ per extra hour (= core/fare.js AHRS/AXH/aHours/planHours)
const AHRS = [[30, 3], [90, 4], [140, 5], [180, 6], [200, 7]], AXH = { mini: 80, sedan: 90, suv: 120, psuv: 150, trav: 180 }, AGRACE = 15;
const hrsTable = tbl => { const t = Array.isArray(tbl) ? tbl.map(r => Array.isArray(r) ? [+r[0], +r[1]] : [+(r && r.km), +(r && r.h)]) : [];
  return t.length && t.every(r => r[0] > 0 && r[1] > 0) ? t.sort((x, y) => x[0] - y[0]) : AHRS; };
function aHours(totKm, tbl) { const t = hrsTable(tbl), k = n(totKm); for (const [km, h] of t) if (k <= km) return h; const [lk, lh] = t[t.length - 1]; return lh + Math.ceil((k - lk) / 35); }
const planHours = (leave, ret) => n(leave) && n(ret) > n(leave) ? Math.ceil(Math.max(0, n(ret) - n(leave) - AGRACE * 6e4) / 18e5) / 2 : 0;
function tariffs(c) {            // = applyTariff() in the customer app
  const RENT = JSON.parse(JSON.stringify(RENT0)), XKM = { ...XKM0 }, XHR = { ...XHR0 };
  const R1 = { ...ORATE0 }, B1 = { ...OBATA0 }, R = { ...ORATE0 }, B = { ...OBATA0 }, O = { ...OUT0 };
  const o = c && c.out;
  if (o) {
    Object.keys(R).forEach(id => {
      R1[id] = +((o.rate1 && o.rate1[id] > 0) ? o.rate1[id] : (o.rate && o.rate[id] > 0 ? o.rate[id] : R1[id]));
      B1[id] = +((o.bata1 && o.bata1[id] != null) ? o.bata1[id] : (o.bata && o.bata[id] != null ? o.bata[id] : B1[id]));
      if (o.rate && o.rate[id] > 0) R[id] = +o.rate[id];
      if (o.bata && o.bata[id] != null) B[id] = +o.bata[id];
    });
    if (o.min1 != null) O.min1 = +o.min1; if (o.mind != null) O.mind = +o.mind; if (o.daykm >= 100) O.daykm = +o.daykm;
    if (o.longKm != null) O.longKm = +o.longKm; if (o.longPct != null) O.longPct = +o.longPct;
  }
  const r = c && c.rent;
  if (r) Object.keys(RENT).forEach(id => {
    if (r.price && Array.isArray(r.price[id])) RENT[id] = r.price[id].map(x => +x > 0 ? +x : null);
    if (r.xkm && r.xkm[id] != null) XKM[id] = +r.xkm[id];
    if (r.xhr && r.xhr[id] != null) XHR[id] = +r.xhr[id];
  });
  return { RENT, XKM, XHR, R1, B1, R, B, O };
}
function rentPrice(RENT, id, h) {  // = rentPrice() in the customer app
  const row = RENT[id]; if (!row) return null;
  const pts = RANCH.map((x, i) => [x, row[i]]).filter(x => x[1] != null);
  if (!pts.length || h < pts[0][0] || h > pts[pts.length - 1][0]) return null;
  for (let i = 0; i < pts.length; i++) {
    if (pts[i][0] === h) return pts[i][1];
    if (pts[i][0] > h) { const [a, pa] = pts[i - 1], [b, pb] = pts[i]; return Math.round((pa + (pb - pa) * (h - a) / (b - a)) / 50) * 50 - 1; }
  }
  return null;
}
const istDay = ms => Math.floor((+ms + 19800000) / 864e5);    // Indian calendar day number
// Returns null when fine, else {fare, km, was, wasKm, tariff} (the corrected booking fields).
function rentCheck(b, c) {
  const t = b.tariff || {}, T = tariffs(c), id = b.veh, h = n(t.h);
  if (!PKG_H.includes(h)) return null;                         // unknown package: the office sees it anyway
  const want = rentPrice(T.RENT, id, h); if (!want) return null;
  const xkm = Math.max(n(t.xkm), n(T.XKM[id])), xhr = Math.max(n(t.xhr), n(T.XHR[id]));
  const low = n(b.fare) < want - 5, tlow = n(t.km) !== h * 10 || n(t.xkm) < n(T.XKM[id]) || n(t.xhr) < n(T.XHR[id]) || n(t.price) < want - 5;
  if (!low && !tlow) return null;
  const fare = low ? want : n(b.fare);
  return { fare, km: h * 10, was: n(b.fare), wasKm: n(b.km), tariff: { ...t, t: 'rent', h, km: h * 10, price: Math.max(n(t.price), want), xkm, xhr } };
}
function outCheck(b, c) {
  const t = b.tariff || {}, T = tariffs(c), id = b.veh, o = (c && c.out) || {};
  const O = T.O, crow = crowKm(b.from, b.to);
  const km = Math.round(Math.max(n(t.km), crow * 1.1));        // one-way road km; highways run only ~1.12 × the straight line
  if (!km) return null;
  const cat = outCat(km, o.cat), A = cat === 'A';
  const one = !A && (t.otype || b.otype) !== 'round';          // category A: round trip only, whatever the app sent
  const rate = (one ? T.R1 : T.R)[id], bata0 = (one ? T.B1 : T.B)[id];
  if (!(rate > 0) || bata0 == null) return null;
  const bata = catBata(o.cb, cat, id, bata0), mind = A ? 0 : O.mind;
  let days;
  if (one) days = Math.max(1, Math.ceil(km / O.daykm));
  else {
    const leave = n(b.when), back = n(b.retAt) || leave;
    days = Math.max((leave ? istDay(back) - istDay(leave) + 1 : 1), Math.ceil(2 * km / O.daykm), 1);
  }
  const billed = one ? Math.max(km, O.min1) : Math.max(km * 2, mind * days);
  const extra = one && O.longPct > 0 && km > O.longKm ? Math.round((km - O.longKm) * rate * O.longPct / 100) : 0;
  // category A (always round trip): hours in the price; time the customer booked beyond them is in the quote
  let hrs = null;
  if (A) {
    const ph = aHours(km * 2, o.hrs), xh = o.xh && +o.xh[id] > 0 ? +o.xh[id] : n(AXH[id]), plan = planHours(b.when, b.retAt);
    if (xh) hrs = { ph, xh, plan, hx: Math.round(Math.max(0, plan - ph) * xh) };
  }
  const want = Math.round((billed * rate + bata * days + extra + (hrs ? hrs.hx : 0)) / 10) * 10;
  const tar = { ...t, t: 'out', otype: one ? 'one' : 'round', km, days, rate, bata, min1: O.min1, mind, cat, daykm: O.daykm, longKm: O.longKm, longPct: O.longPct, ...(hrs || {}) };
  const low = n(b.fare) < want - 10;
  const tlow = n(t.km) < km || n(t.days) < days || n(t.rate) < rate || n(t.bata) < bata || n(t.min1) < O.min1 || n(t.mind) < mind
    || (A && t.otype !== 'round')
    || (t.daykm != null && n(t.daykm) > O.daykm) || n(t.longPct) < O.longPct
    || (hrs && (n(t.ph) !== hrs.ph || n(t.xh) < hrs.xh || n(t.plan) < hrs.plan || n(t.hx) < hrs.hx));
  if (!low && !tlow) return null;
  return { fare: low ? want : n(b.fare), km: low ? billed : n(b.km), was: n(b.fare), wasKm: n(b.km), tariff: tar };
}

// ---- booking limits per app customer: at most 3 open rides at once and 8 new bookings an hour
const LIMIT_OPEN = 3, LIMIT_HOUR = 8;
// lim = limits/{uid} doc {open:[ids], hr:hour start ms, n}; openNow = ids of those still searching/assigned/ontrip
function bookingLimit(lim, openNow, now) {
  lim = lim || {}; const hr = Math.floor(now / 3600e3) * 3600e3, cnt = lim.hr === hr ? n(lim.n) : 0;
  if (openNow.length >= LIMIT_OPEN) return { ok: false, why: 'open' };
  if (cnt >= LIMIT_HOUR) return { ok: false, why: 'hour' };
  return { ok: true, hr, n: cnt + 1 };
}

// '2026-11-04_0230' — Indian date and time, for backup folder names
// website enquiries in the last hour (including this one): same = from this phone, all = from everyone
const enquiryFlood = (same, all) => same > 3 ? 'auto: more than 3 from this number in an hour' : all > 40 ? 'auto: more than 40 in an hour' : null;
const istStamp = ms => new Date(ms + 19800000).toISOString().slice(0, 16).replace('T', '_').replace(':', '');

// Driver watch (every 2 min): a driver whose ON switch is still on but whose phone has sent nothing.
//  ≥30 min silent → one reminder push per silent spell (6:00–23:00 IST only, never at night)
//  ≥3 h silent    → the driver STAYS ON (owner, 4 Dec 2026); the owner is told once per silent spell.
//  phone said "switching off" → OFF by the server (autoOff); the driver app goes back ON by itself when opened.
// Skipped: blocked drivers, a driver on a job (live.busy / live.bk).
const WATCH = { nudge: 30 * MIN, pause: 3 * 60 * MIN };
const istHour = now => new Date(now + 330 * MIN).getUTCHours();
function driverWatch(drv, live, w, now) {
  if (!drv || drv.online !== true || drv.blocked) return null;
  if (live && (live.busy || live.bk)) return null;
  const ms = x => (x && x.toMillis ? x.toMillis() : 0);
  const at = Math.max(ms(live && live.updatedAt), ms(drv.updatedAt));
  if (!at) return null;
  const gap = now - at, day = istHour(now) >= 6 && istHour(now) < 23;
  if (live && live.pwr === 'off' && gap >= 2 * MIN) return { pause: true, push: false, gap, off: true };   // the phone said it was switched off
  // 4 Dec 2026 (owner): a driver who switched ON stays ON until he switches OFF himself (or the office does) — hours or days.
  // 3 h of silence no longer switches him off: the owner is told once per silent spell (silent), the driver stays ON.
  if (gap >= WATCH.pause) return w && ms(w.silentAt) > at ? null : { silent: true, gap };
  if (gap >= WATCH.nudge && day && !(w && ms(w.nudgeAt) > at)) return { nudge: true, gap };
  return null;
}
// Wake push (owner, 9 Dec 2026: "ON until I switch OFF myself — the signal must never stop").
// A driver who is ON, whose phone did not say "switching off", and whose last signal is 4 min old or more gets a silent
// high-priority data push {type:'wake'}: the driver app (1.0.17+) starts its duty service again and sends the position.
// No sound, nothing on screen, day and night, also during a ride. Spaced out inside one silent spell so a phone that is
// really unreachable is not pushed all day: at once, then 6, 15, 30 and every 60 min; a new signal starts the count again.
const WAKE = { gap: 4 * MIN, steps: [0, 6 * MIN, 15 * MIN, 30 * MIN, 60 * MIN] };
function wakeDue(drv, live, w, now) {
  if (!drv || drv.online !== true || drv.blocked || !drv.fcm) return null;
  if (live && live.pwr === 'off') return null;
  const ms = x => (x && x.toMillis ? x.toMillis() : 0);
  const at = ms(live && live.updatedAt) || ms(drv.updatedAt); if (!at) return null;
  const gap = now - at; if (gap < WAKE.gap) return null;
  const last = ms(w && w.wakeAt), n = last > at ? (+w.wakeN || 0) : 0;
  if (n > 0 && now - last < WAKE.steps[Math.min(n, WAKE.steps.length - 1)]) return null;
  return { wake: true, n: n + 1, gap };
}
const watchMsg = (kind, lang) => {
  const ta = lang !== 'en';
  return kind === 'pause'
    ? { title: ta ? 'நீங்க OFF ஆக்கப்பட்டீங்க' : 'You were switched OFF', body: ta ? '3 மணி நேரமா உங்க phone-ல இருந்து signal வரல. App-ஐ திறந்தா தானா மறுபடி ON ஆகும்.' : 'No signal from your phone for 3 hours. Open the app and you will be ON again.' }
    : { title: ta ? 'App-ஐ ஒரு தடவை திறங்க' : 'Please open the app', body: ta ? 'நீங்க ON-ல இருக்கீங்க, ஆனா phone-ல இருந்து signal வரல. Ride வராம போகலாம்.' : 'You are ON but your phone is not sending a signal. You may miss rides.' };
};

// Owner alerts (push to the owner's phone, sent by housekeeping). Each alert at most once:
//  wait   — a city ride still searching 2 min after booking (once per booking)
//  noready — daytime (6:00–23:00 IST), drivers are ON but none has sent a signal in 3 min (at most every 30 min)
//  paused — drivers who are ON but whose phone has been silent for 3 h (names); they stay ON
function ownerAlerts({ open, ready, on, paused, sent, now, moved }) {
  const ms = x => (x && x.toMillis ? x.toMillis() : +x || 0), out = [], mark = {}, h = istHour(now);
  for (const b of open || []) {
    if (b.status !== 'searching' || (b.kind && b.kind !== 'ride') || b.driverPhone) continue;
    const at = ms(b.createdAt); if (!at || now - at < 2 * MIN || now - at > 20 * MIN) continue;
    if (sent && sent['bk_' + b.id]) continue;
    const f = (b.from && (b.from.ta || b.from.en)) || '', t = (b.to && (b.to.ta || b.to.en)) || '';
    out.push({ kind: 'wait', tag: 'wait-' + b.id, title: 'Ride காத்திருக்கு, driver இல்லை', body: `${f}${t ? ' → ' + t : ''} · ${b.veh || ''} · ₹${b.fare || ''} · ${Math.floor((now - at) / MIN)} நிமிஷம்` });
    mark['bk_' + b.id] = true;
  }
  if (h >= 6 && h < 23 && on > 0 && ready === 0 && !(sent && now - ms(sent.noready) < 30 * MIN)) {
    out.push({ kind: 'noready', tag: 'noready', title: 'இப்போ ரெடி வண்டி இல்லை', body: `ON-ல ${on} பேர், ஆனா யார் phone-ம் signal அனுப்பல. Office → Drivers → தொலைஞ்சது.` });
    mark.noready = now;
  }
  for (const x of moved || []) {
    const b = x.b || {}, f = (b.from && (b.from.ta || b.from.en)) || '', who = b.driverName || b.driverPhone || '';
    out.push(x.alert
      ? { kind: 'tripoff', tag: 'tripoff-' + x.id, title: 'Trip-ல இருக்கிற driver phone off', body: `${who} · ${f} · customer-ஐ அழைங்க` }
      : { kind: 'moved', tag: 'moved-' + x.id, title: 'Ride வேற driver-க்கு மாத்தப்பட்டது', body: `${who} ${x.why === 'phoneoff' ? 'phone switch off' : 'தொடர்பு இல்லை'} · ${f}` });
  }
  if (paused && paused.length) out.push({ kind: 'paused', tag: 'paused-' + now, title: `${paused.length} driver phone-ல signal இல்ல`, body: `ON-ல இருக்காங்க, ஆனா 3 மணி நேரமா signal இல்லை: ${paused.slice(0, 5).join(', ')}${paused.length > 5 ? ' …' : ''}` });
  return { out, mark };
}

// Driver scorecard samples (every housekeeping run = 2 minutes): per IST day, per driver, minutes ON, minutes with a
// fresh signal (ready or on a job) and how many times the server switched them OFF. Stored in stats/d<YYYYMMDD>.
const statDay = now => { const d = new Date(now + 330 * MIN); return 'd' + d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0'); };
function scoreSample(drv, live, now, step) {
  if (!drv || drv.online !== true || drv.blocked) return null;
  const fresh = !!(live && live.updatedAt && now - live.updatedAt.toMillis() <= 3 * MIN);
  return { on: step, act: fresh ? step : 0, job: fresh && (live.busy || live.bk) ? step : 0 };
}

// Demand map: where rides are booked, per time of day (IST), from the last 14 days of bookings. Cells ≈ 550 m.
// Bands: m 5–11, a 11–16, e 16–21, n 21–5. Top 8 cells per band, each named by its most common pickup name.
const BANDS = ['m', 'a', 'e', 'n'];
const bandOf = h => (h >= 5 && h < 11 ? 'm' : h >= 11 && h < 16 ? 'a' : h >= 16 && h < 21 ? 'e' : 'n');
// A usable place name: the first address part that is not a door number ("4", "15/5", "No. 12", "80B")
function placeName(v) {
  for (const part of String(v || '').split(',')) {
    const t = part.trim();
    if (t.length >= 3 && !/^(no\.?\s*)?[\d\s\/\-]+[a-z]?$/i.test(t)) return t.slice(0, 40);
  }
  return '';
}
function demandMap(bookings, now, days) {
  const ms = x => (x && x.toMillis ? x.toMillis() : +x || 0), from = now - (days || 14) * 864e5, cells = {};
  for (const b of bookings || []) {
    const f = b && b.from, at = ms(b && b.createdAt);
    if (!f || typeof f.lat !== 'number' || typeof f.lon !== 'number' || !at || at < from || at > now) continue;
    if (b.cancelReason === 'limit') continue;
    const band = bandOf(istHour(at)), la = Math.round(f.lat / 0.005) * 0.005, lo = Math.round(f.lon / 0.005) * 0.005, k = band + la.toFixed(3) + lo.toFixed(3);
    const c = cells[k] || (cells[k] = { band, n: 0, sl: 0, so: 0, names: {} });
    c.n++; c.sl += f.lat; c.so += f.lon;
    const nm = placeName(f.ta) || placeName(f.en), ne = placeName(f.en) || nm;
    if (nm) { const o = c.names[nm] || (c.names[nm] = { n: 0, en: ne }); o.n++; }
  }
  const out = { m: [], a: [], e: [], n: [] };
  for (const c of Object.values(cells)) {
    const best = Object.entries(c.names).sort((x, y) => y[1].n - x[1].n)[0];
    out[c.band].push({ lat: +(c.sl / c.n).toFixed(5), lon: +(c.so / c.n).toFixed(5), n: c.n, ta: best ? best[0] : '', en: best ? best[1].en : '' });
  }
  for (const k of BANDS) out[k] = out[k].sort((x, y) => y.n - x.n).slice(0, 8);
  return out;
}

// New-ride push: which driver tokens get the 1.0.17 data message (app version reported in drivers.dev.app) and which the
// old notification. Data values must be strings; only what the ring needs (no customer name or phone).
function splitDriverTokens(drivers) {
  const data = [], note = [];
  for (const d of drivers || []) {
    if (!d || !d.fcm) continue;
    const app = String((d.dev && d.dev.app) || '');
    (/^1\.0\.(1[7-9]|[2-9]\d)\+/.test(app) || /^1\.[1-9]/.test(app) ? data : note).push(d.fcm);
  }
  return { data: data.slice(0, 500), note: note.slice(0, 500) };
}
// A ride stops waiting (a driver took it, or it was cancelled): the other drivers' phones that are ringing it stop at once
// (data message to 1.0.25+ phones; older ones stop when their ride list updates). null = nothing to send.
function takenNow(before, after) {
  if (!before || !after || before.status !== 'searching' || after.status === 'searching') return null;
  return { type: 'taken', bookingId: '', veh: String(after.veh || ''), except: String(after.driverPhone || ''), why: after.status === 'cancelled' ? 'cancelled' : 'taken' };
}
// Ride pushed again while nobody has taken it (seconds after the first push; the customer's search is ~2–3 min).
const REPUSH = [20, 20, 25, 35];
const repushNow = b => !!b && b.status === 'searching' && !b.driverPhone && (b.kind || 'ride') !== 'outstation' && (b.kind || 'ride') !== 'rental';
function ridePushData(id, b) {
  const s = v => String(v == null ? '' : v).slice(0, 120);
  return { type: 'ride', bookingId: s(id), veh: s(b.veh), kind: s(b.kind || 'ride'), fare: s(b.fare), tip: s(b.tip || 0),
    from: s(b.from && (b.from.ta || b.from.en)), to: s(b.to && (b.to.ta || b.to.en)),
    // 1.0.20: the phone rings by itself if the page sleeps too long — it needs the pickup point (distance) and the time
    flat: s(b.from && b.from.lat), flon: s(b.from && b.from.lon), when: s(b.when || ''),
    km: s(b.km ? Math.round(b.km * 10) / 10 : '') };   // trip distance for the card the phone shows by itself
}

// Driver subscription (27 Nov, owner's decision): instead of commission a driver may buy a day / week / month plan from
// the wallet (price per vehicle type in config/app.subs, set by the owner; 0 / empty = not offered). While it runs, rides
// done carry no commission; when it ends the driver is back on commission by itself. Bought only through the server.
const SUBDUR = { day: 864e5, week: 7 * 864e5, month: 30 * 864e5 };
const tms = x => (x && x.toMillis ? x.toMillis() : +x || 0);
const subActive = (sub, at) => !!sub && tms(sub.from) <= at && tms(sub.until) > at;
function subPrice(cfg, veh, plan) {
  const v = cfg && cfg.subs && cfg.subs[veh], p = v ? Math.round(+v[plan] || 0) : 0;
  return p > 0 && p <= 100000 ? p : 0;
}
function buySubDecide(drv, cfg, plan, now) {
  if (!SUBDUR[plan]) return { ok: false, why: 'plan' };
  if (!drv) return { ok: false, why: 'driver' };
  if (drv.blocked) return { ok: false, why: 'blocked' };
  if (!drv.veh) return { ok: false, why: 'veh' };
  const price = subPrice(cfg, drv.veh, plan);
  if (!price) return { ok: false, why: 'off' };
  if (subActive(drv.sub, now)) return { ok: false, why: 'active' };
  const wallet = Math.round(+drv.wallet || 0);
  if (wallet < price) return { ok: false, why: 'wallet', need: price - wallet };
  return { ok: true, price, walletAfter: wallet - price, sub: { plan, veh: drv.veh, price, from: now, until: now + SUBDUR[plan] } };
}

// A ride whose driver went silent before pickup (27 Nov, owner): the customer must not wait for a driver who cannot come.
//  - the phone said it was being switched off (live.pwr = "off", app 1.0.19+) and stayed silent 2 min → give the ride
//    to another driver (2 min so a quick restart does not lose the ride);
//  - an app that sends its position itself (1.0.17+) has been silent 5 min while going to pickup → same.
//  Only local rides, assigned, driver not yet at pickup, assigned at least 2 min ago. On a trip: never — the owner is told.
// Old apps (1.0.16 and before) go quiet in the background on their own, so silence alone is not trusted for them.
const REASSIGN = { off: 2 * MIN, silent: 5 * MIN };
const newApp = drv => /^1\.0\.(1[7-9]|[2-9]\d)\+/.test(String((drv && drv.dev && drv.dev.app) || '')) || /^1\.[1-9]/.test(String((drv && drv.dev && drv.dev.app) || ''));
function reassignCheck(b, live, drv, now) {
  if (!b || !b.driverPhone || !live) return null;
  const ms = x => (x && x.toMillis ? x.toMillis() : +x || 0), at = ms(live.updatedAt), asg = ms(b.assignedAt), gap = now - at;
  if (b.status === 'ontrip') return live.pwr === 'off' && gap >= REASSIGN.off ? { alert: 'ontrip-off', gap } : null;
  if (b.status !== 'assigned' || b.arrivedAt) return null;
  if (b.kind && b.kind !== 'ride' && b.kind !== 'schedule') return null;
  if (b.when && +b.when > now + 45 * MIN) return null;            // a ride for later: there is time
  if (!asg || now - asg < 2 * MIN) return null;
  if (live.pwr === 'off' && gap >= REASSIGN.off) return { why: 'phoneoff', gap };
  if (newApp(drv) && gap >= REASSIGN.silent && now - asg >= REASSIGN.silent) return { why: 'nosignal', gap };
  return null;
}

// ---- referral (owner 28 Nov; Office → Settings → Growth, off until the owner turns it on)
// A new customer who came from a friend's link: when their FIRST ride is done, both get `amt` off a later ride.
// Credits live in credits/{phone} (server writes only). A booking asks for a discount; the server holds it from the
// credit when the booking is made, gives it back if the ride is cancelled, and pays the driver the same amount when done.
const REF_MAX = 500;
const refAmt = c => { const r = c && c.grow && c.grow.ref; const a = Math.round(+(r && r.amt) || 0); return r && r.on && a > 0 ? Math.min(a, REF_MAX) : 0; };
const isPh = p => /^\+91[6-9]\d{9}$/.test(String(p || ''));
// should this finished ride pay a referral? (all facts checked by the server)
function referDecide(o) {
  const amt = refAmt(o.cfg);
  if (!amt || !isPh(o.refBy) || !isPh(o.phone) || o.refBy === o.phone || o.already || !o.referrerExists || o.doneCount !== 1) return 0;
  return amt;
}
// how much discount a booking may take: what it asked for, no more than the credit, the fare, or REF_MAX
const discTake = (want, have, fare) => Math.max(0, Math.floor(Math.min(n(want), n(have), n(fare), REF_MAX)));
// ---- GPS meter check (28 Nov): the server's own km from bookings/{id}/track vs what the driver's phone billed
// srv = METER.summary(replay) ; returns {flag, srv} — flag '' when fine. Only the office sees flags; money is not changed here.
function meterCheck(b, srv) {
  const t = (b && b.tariff) || {}, fx = (b && b.fx) || {}, g = fx.gps || null, billed = n(fx.km), paidByGps = t.mode === 'upfront' || t.mode === 'meter';
  let flag = '';
  if (g && n(g.mock) > 0) flag = 'mock';
  else if (paidByGps && g && n(g.km) >= 0.3 && (!srv || srv.pts < 2)) flag = 'notrack';
  else if (paidByGps && srv && srv.pts >= 2 && billed > srv.km * 1.05 + 0.3) flag = 'high';
  else if (srv && srv.pts >= 2 && n(b.km) > 0 && srv.km > n(b.km) * 1.6 && srv.km - n(b.km) > 2) flag = 'long';
  return { flag, srv: srv ? { km: srv.km, gapKm: srv.gapKm, waitMin: srv.waitMin, gaps: srv.gaps, jumps: srv.jumps, pts: srv.pts } : null };
}
// ---- coupons (owner 28 Nov; Office → Settings → Coupons). coupons/{CODE}: {on, type:'amt'|'pct', val, max, min, limit,
// used, until (ms, 0 = none), first (first ride only)}. One use per customer. Returns {disc, why} — why = '' when fine.
const COUPON_RE = /^[A-Z0-9]{4,16}$/;
function couponDecide(cp, o) {
  const fare = n(o && o.fare), now = +(o && o.now) || 0;
  if (!cp) return { disc: 0, why: 'unknown' };
  if (cp.on !== true) return { disc: 0, why: 'off' };
  if (n(cp.until) && now > n(cp.until)) return { disc: 0, why: 'expired' };
  if (n(cp.limit) && n(cp.used) >= n(cp.limit)) return { disc: 0, why: 'used-up' };
  if (o.usedByMe) return { disc: 0, why: 'used' };
  if (cp.first && !o.firstRide) return { disc: 0, why: 'first-only' };
  if (n(cp.min) && fare < n(cp.min)) return { disc: 0, why: 'min' };
  let d = cp.type === 'pct' ? Math.floor(fare * Math.min(100, n(cp.val)) / 100) : Math.floor(n(cp.val));
  if (cp.type === 'pct' && n(cp.max)) d = Math.min(d, Math.floor(n(cp.max)));
  d = Math.max(0, Math.min(d, Math.floor(fare), REF_MAX));
  return d > 0 ? { disc: d, why: '' } : { disc: 0, why: 'zero' };
}

// Wallet money moved by the office (owner): every change goes through the server with a ledger line.
//  recharge: approve a driver's UPI recharge request once; one UTR can be credited only once, ever
//  bonus   : the daily bonus from Office → Settings → Growth, once per driver per day, amount from the settings
//  adjust  : owner's manual + / − with a reason
const UTR_RE = /^\d{12}$/;
const istDate = ms => new Date(+ms + 19800000).toISOString().slice(0, 10);
function walletOpDecide(op, x) {
  const kind = String(op && op.kind || ''), drv = x && x.drv, now = +(x && x.now) || 0;
  if (kind === 'recharge') {
    const r = x.rch;
    if (!r) return { ok: false, why: 'no-recharge' };
    if (r.status !== 'pending') return { ok: false, why: 'done' };
    if (!drv) return { ok: false, why: 'no-driver' };
    const amt = Math.round(n(r.amt));
    if (!(amt >= 1 && amt <= 100000)) return { ok: false, why: 'bad-amount' };
    if (!UTR_RE.test(String(r.utr || ''))) return { ok: false, why: 'bad-utr' };
    if (x.utrUsed) return { ok: false, why: 'dup-utr', reject: true };
    return { ok: true, delta: amt, type: 'recharge', utr: String(r.utr) };
  }
  if (!drv) return { ok: false, why: 'no-driver' };
  if (kind === 'bonus') {
    const b = (x.cfg && x.cfg.grow && x.cfg.grow.bonus) || {}, amt = Math.round(n(b.amt)), day = istDate(now);
    if (b.on !== true || !(amt > 0) || amt > 5000) return { ok: false, why: 'bonus-off' };
    if (drv.bonusPaid === day) return { ok: false, why: 'paid-today' };
    return { ok: true, delta: amt, type: 'bonus', day };
  }
  if (kind === 'adjust') {
    const amt = Number(op.amt), why = String(op.reason || '').trim();
    if (typeof op.amt !== 'number' || !Number.isInteger(amt) || amt === 0 || Math.abs(amt) > 20000) return { ok: false, why: 'bad-amount' };
    if (why.length < 3 || why.length > 120) return { ok: false, why: 'reason' };
    return { ok: true, delta: amt, type: 'adjust', reason: why };
  }
  return { ok: false, why: 'bad-kind' };
}

// 2-tap login: may this phone get an OTP now? (callable loginCheck, before any SMS is sent)
//  - at most 5 OTPs per number and 5 per device in any hour (SMS cost, abuse)
//  - driver app: only numbers in drivers/ (added by the office) or with an application; blocked → the reason, no OTP
const OTP_MAX = 5, OTP_WIN = 3600e3;
function loginDecide(x) {
  const now = +x.now || 0, win = a => (a || []).map(Number).filter(t => now - t < OTP_WIN).sort((a, b) => a - b);
  const h = win(x.hits), d = win(x.devHits);
  if (x.app === 'driver') {
    if (!x.drv && !x.appl && !x.staff) return { ok: false, why: 'unregistered' };   // applicants see their application; office numbers see the demo
    if (x.drv && x.drv.blocked) return { ok: false, why: 'blocked', reason: String(x.drv.blockWhy || '').slice(0, 200) };
  }
  for (const a of [h, d]) if (a.length >= OTP_MAX) return { ok: false, why: 'rate', wait: Math.ceil((a[a.length - OTP_MAX] + OTP_WIN - now) / 1000) };
  return { ok: true, hits: h.concat(now), devHits: d.concat(now) };
}

// Our own OTP (sent on WhatsApp): 6 digits, kept only as a salted hash, 5 minutes, 5 tries, then gone.
const OTP_TTL = 5 * 60e3, OTP_TRIES = 5;
const otpHash = (code, salt) => require('crypto').createHash('sha256').update(String(salt) + ':' + String(code)).digest('hex');
function otpNew(now) {
  const c = require('crypto'), code = String(c.randomInt(0, 1e6)).padStart(6, '0'), salt = c.randomBytes(12).toString('hex');
  return { code, doc: { h: otpHash(code, salt), salt, exp: now + OTP_TTL, tries: 0 } };
}
function otpCheck(doc, code, now) {
  if (!doc || !doc.h) return { ok: false, why: 'no-otp' };
  if (now > +doc.exp) return { ok: false, why: 'expired', gone: true };
  if (!/^\d{6}$/.test(String(code || ''))) return { ok: false, why: 'wrong', left: OTP_TRIES - (+doc.tries || 0) };
  const a = Buffer.from(otpHash(code, doc.salt), 'hex'), b = Buffer.from(String(doc.h), 'hex');
  if (a.length === b.length && require('crypto').timingSafeEqual(a, b)) return { ok: true };
  const tries = (+doc.tries || 0) + 1;
  return tries >= OTP_TRIES ? { ok: false, why: 'too-many', gone: true } : { ok: false, why: 'wrong', left: OTP_TRIES - tries, tries };
}
module.exports = { wakeDue, WAKE, OTP_TTL, OTP_TRIES, otpHash, otpNew, otpCheck, OTP_MAX, loginDecide, UTR_RE, istDate, walletOpDecide, COUPON_RE, couponDecide, peakPct, meterCheck, REF_MAX, refAmt, referDecide, discTake, stFare, stFareOf, ST_R, takenNow, REPUSH, repushNow, REASSIGN, reassignCheck, SUBDUR, subActive, subPrice, buySubDecide, splitDriverTokens, ridePushData, placeName, BANDS, bandOf, demandMap, statDay, scoreSample, ownerAlerts, WATCH, istHour, driverWatch, watchMsg, inclKm, enquiryFlood, OUTCAT, outCat, catBata, AHRS, AXH, aHours, planHours, hrsTable, AUTO_GOVT, AREA, autoFare, outsideArea, rentCheck, outCheck, tariffs, rentPrice, istStamp, commissionFor, settle, housekeeping, fareLooksWrong, liveStale, custPush, fareCheck, bookingLimit, nightPct, withNight, crowKm, LIMIT_OPEN, LIMIT_HOUR };
