// Runs the real housekeeping function (driver watch part) against an in-memory database and a fake FCM.
const test = require('node:test'), assert = require('node:assert'), Module = require('module');
const store = new Map(); let NOW = Date.parse('2026-11-27T05:00:00Z'); // 10:30 IST
const T = ms => ({ toMillis: () => ms, __ms: ms });
const TS = () => ({ __ts: true });
const fix = v => (v && v.__ts ? T(NOW) : v);
const apply = (cur, d) => { const o = { ...(cur || {}) }; for (const [k, v] of Object.entries(d)) { if (v === null) delete o[k]; else if (v && v.__inc != null) o[k] = (+o[k] || 0) + v.__inc; else if (v && typeof v === 'object' && !v.__ts && !v.toMillis && !Array.isArray(v)) o[k] = apply(o[k], v); else o[k] = fix(v); } return o; };
const snap = path => ({ exists: store.has(path), data: () => (store.has(path) ? { ...store.get(path) } : undefined), ref: docRef(path), id: path.split('/').pop() });
function docRef(path) {
  return { path, id: path.split('/').pop(), get: async () => snap(path),
    set: async (d, o) => { store.set(path, apply(o && o.merge ? store.get(path) : {}, d)); },
    delete: async () => { store.delete(path); },
    update: async d => { if (!store.has(path)) throw new Error('NOT_FOUND ' + path); store.set(path, apply(store.get(path), d)); } };
}
const coll = name => {
  const q = (filters) => ({ where: (f, op, v) => q([...filters, [f, op, v]]), limit: () => q(filters),
    get: async () => { const docs = [...store.keys()].filter(k => k.startsWith(name + '/') && k.split('/').length === 2).map(snap)
      .filter(s => filters.every(([f, op, v]) => { const x = s.data()[f]; return op === '==' ? x === v : op === 'in' ? v.includes(x) : op === '<' ? false : true; }));
      return { docs, size: docs.length, empty: !docs.length, forEach: fn => docs.forEach(fn) }; } });
  return q([]);
};
const db = { doc: docRef, collection: coll,
  runTransaction: async fn => { const q = []; const r = await fn({ get: x => x.get(), update: (x, d) => q.push(() => x.update(d)), set: (x, d) => q.push(() => x.set(d)) }); for (const f of q) await f(); return r; },
  getAll: async (...r) => r.map(x => snap(x.path)), recursiveDelete: async () => {},
  batch: () => { const ops = []; return { update: (r, d) => ops.push([r, d]), commit: async () => { for (const [r, d] of ops) await r.update(d); } }; } };
let sent = [], wakes = [], failToken = '';   // wakes: the silent {type:'wake'} data pushes (9 Dec 2026), kept apart from the visible ones
const mocks = {
  'firebase-admin': { initializeApp() {}, firestore: () => db, messaging: () => ({ send: async m => { if (m.token === failToken) { const e = new Error('x'); e.code = 'messaging/registration-token-not-registered'; throw e; } (m.data && m.data.type === 'wake' ? wakes : sent).push(m); } }), auth: () => ({}) },
  'firebase-admin/firestore': { FieldValue: { serverTimestamp: TS, increment: n => ({ __inc: n }), delete: () => null } },
  'firebase-functions/v2/firestore': { onDocumentUpdated: (o, h) => h, onDocumentCreated: (o, h) => h, onDocumentWritten: (o, h) => h },
  'firebase-functions/v2/scheduler': { onSchedule: (o, h) => h },
  'firebase-functions/v2/https': { onCall: (o, h) => h, onRequest: (o, h) => h, HttpsError: Error },
  'firebase-functions/v2': { setGlobalOptions() {}, logger: { info() {}, warn() {}, error: (...a) => { throw new Error('logger.error ' + JSON.stringify(a)); } } },
  'firebase-functions/params': { defineString: () => ({ value: () => '' }), defineSecret: () => ({ value: () => '' }) }
};
const load0 = Module._load; Module._load = function (req, ...rest) { return mocks[req] || load0.call(this, req, ...rest); };
const F = require('../index.js'); Module._load = load0;
const realNow = Date.now; const run = async () => { Date.now = () => NOW; try { await F.housekeeping(); } finally { Date.now = realNow; } };
const drv = (ph, ago, extra) => { store.set('drivers/' + ph, { name: ph, veh: 'mini', online: true, fcm: 'tok' + ph, updatedAt: T(NOW - 99 * 3600e3), ...extra }); store.set('live/' + ph, { online: ago < 10 * 60e3, updatedAt: T(NOW - ago) }); };
const reset = () => { store.clear(); sent = []; wakes = []; failToken = ''; store.set('config/app', {}); };

test('ready driver untouched; 30 min silent → one reminder; not again in the same spell', async () => {
  reset(); drv('A', 2 * 60e3); drv('B', 35 * 60e3);
  await run();
  assert.equal(sent.length, 1); assert.equal(sent[0].token, 'tokB'); assert.match(sent[0].android.notification.body, /signal வரல/);
  assert.equal(store.get('drivers/B').online, true, 'reminder does not switch off');
  assert.equal(store.get('drivers/A').online, true); assert.equal(store.get('watch/A'), undefined);
  NOW += 10 * 60e3; sent = []; await run(); assert.equal(sent.length, 0, 'no repeat');
  store.set('live/B', { online: true, updatedAt: T(NOW) }); NOW += 40 * 60e3; store.set('live/A', { online: true, updatedAt: T(NOW - 60e3) }); await run(); assert.deepEqual(sent.map(m => m.token), ['tokB'], 'new silent spell → reminder again');
});
test('3 h silent → the driver STAYS ON (owner, 4 Dec 2026): no autoOff, no push to him, owner told once per silent spell', async () => {
  reset(); drv('C', 3 * 3600e3 + 60e3);
  await run();
  const c = store.get('drivers/C'); assert.equal(c.online, true, 'still ON'); assert.equal(c.autoOff, undefined, 'never switched off by the server');
  assert.equal(sent.length, 0, 'no "you were switched OFF" push');
  assert.equal(store.get('watch/C').gapMin, 181); assert.equal(store.get('watch/C').silentAt.toMillis(), NOW);
  for (const h of [1, 24, 120]) { NOW += h * 3600e3; await run(); assert.equal(store.get('drivers/C').online, true, 'still ON after ' + h + ' more hours'); }
  assert.equal(store.get('drivers/C').autoOff, undefined);
});
test('night: no push, no reminders, nobody switched off; on a job / blocked / office switch skipped', async () => {
  reset(); NOW = Date.parse('2026-11-26T20:00:00Z'); // 01:30 IST
  drv('N1', 40 * 60e3); drv('N2', 4 * 3600e3); drv('J', 5 * 3600e3); store.set('live/J', { busy: true, bk: 'b1', updatedAt: T(NOW - 5 * 3600e3) }); drv('X', 5 * 3600e3, { blocked: true });
  await run();
  assert.equal(sent.length, 0); assert.equal(store.get('drivers/N1').online, true); assert.equal(store.get('drivers/N2').online, true, '4 h silent at night: stays ON');
  assert.equal(store.get('drivers/J').online, true); assert.equal(store.get('drivers/X').online, true);
  reset(); NOW = Date.parse('2026-11-27T05:00:00Z'); store.set('config/app', { noWatch: true }); drv('Q', 5 * 3600e3); await run();
  assert.equal(store.get('drivers/Q').online, true, 'noWatch switch stops it');
});
test('a dead push token is removed when the reminder push fails; the driver stays ON', async () => {
  reset(); drv('D', 40 * 60e3); failToken = 'tokD'; await run();
  assert.equal(store.get('drivers/D').online, true); assert.equal(store.get('drivers/D').fcm, undefined);
});
test('owner alerts reach the owner phone: waiting ride once, paused drivers, no ready driver; dead token removed', async () => {
  reset(); NOW = Date.parse('2026-11-27T05:00:00Z');
  store.set('staff/+918220201462', { role: 'owner', active: true }); store.set('staff/+918220201462/private/push', { fcm: 'OWN' });
  store.set('staff/+917000000001', { role: 'staff', active: true }); store.set('staff/+917000000001/private/push', { fcm: 'STAFF' });
  store.set('bookings/b1', { status: 'searching', kind: 'ride', veh: 'mini', fare: 150, from: { ta: 'காட்பாடி' }, to: { ta: 'CMC' }, createdAt: T(NOW - 3 * 60e3) });
  drv('P', 4 * 3600e3); drv('W', 12 * 60e3);
  await run();
  const own = sent.filter(m => m.token === 'OWN');
  assert.deepEqual(own.map(m => m.data.kind).sort(), ['noready', 'paused', 'wait']);
  assert.equal(sent.filter(m => m.token === 'STAFF').length, 0, 'staff do not get owner alerts');
  assert.equal(own.find(m => m.data.kind === 'wait').webpush.fcmOptions.link.endsWith('/office/'), true);
  sent = []; NOW += 2 * 60e3; await run();
  assert.equal(sent.filter(m => m.token === 'OWN').length, 0, 'nothing repeated 2 min later');
  store.set('staff/+918220201462/private/push', { fcm: 'DEAD' }); failToken = 'DEAD'; NOW += 31 * 60e3; drv('Q', 40 * 60e3); await run();
  assert.equal(store.get('staff/+918220201462/private/push'), undefined, 'dead owner token removed');
});

test('scorecard: minutes ON / with signal / on a job per IST day, and server OFF count', async () => {
  reset(); NOW = Date.parse('2026-11-27T05:00:00Z');
  drv('R', 60e3); drv('S', 20 * 60e3); drv('J', 60e3); store.set('live/J', { busy: true, bk: 'b9', updatedAt: T(NOW - 60e3) }); drv('O', 4 * 3600e3); drv('B', 60e3, { blocked: true });
  store.set('drivers/F', { online: false });
  await run(); NOW += 2 * 60e3; await run();
  const st = store.get('stats/d20261127');
  assert.deepEqual(st.R, { on: 4, act: 4, job: 0 });
  assert.deepEqual(st.S, { on: 4, act: 0, job: 0 });
  assert.deepEqual(st.J, { on: 4, act: 4, job: 4 });
  assert.deepEqual(st.O, { on: 4, act: 0, job: 0 }, '4 h silent: stays ON (owner, 4 Dec 2026) — ON minutes keep counting, signal minutes stay 0, no server OFF');
  assert.equal(st.B, undefined); assert.equal(st.F, undefined);
  NOW = Date.parse('2026-11-27T18:35:00Z'); await run(); // 00:05 IST next day
  assert.ok(store.get('stats/d20261128'), 'new IST day → new record');
});

test('demand map written to config/demand at most once an hour', async () => {
  reset(); NOW = Date.parse('2026-11-27T05:00:00Z');
  store.set('bookings/k1', { status: 'done', from: { lat: 12.97, lon: 79.159, ta: 'காட்பாடி', en: 'Katpadi' }, createdAt: T(NOW - 864e5) });
  await run(); const d = store.get('config/demand'); assert.equal(d.days, 14); assert.equal(d.total, 1);
  store.set('bookings/k2', { status: 'done', from: { lat: 12.97, lon: 79.159, ta: 'காட்பாடி', en: 'Katpadi' }, createdAt: T(NOW - 864e5) });
  NOW += 10 * 60e3; await run(); assert.equal(store.get('config/demand').total, 1, 'not rebuilt within the hour');
  NOW += 55 * 60e3; await run(); assert.equal(store.get('config/demand').total, 2);
});

test('ride before pickup: driver phone switched off → back to searching for others, driver excluded and paused, owner told', async () => {
  reset(); NOW = Date.parse('2026-11-27T05:00:00Z');
  store.set('staff/+918220201462', { role: 'owner', active: true }); store.set('staff/+918220201462/private/push', { fcm: 'OWN' });
  drv('X', 3 * 60e3, { dev: { app: '1.0.17+' }, name: 'Xavier' }); store.set('live/X', { updatedAt: T(NOW - 3 * 60e3), pwr: 'off', bat: 40 });
  store.set('bookings/r1', { status: 'assigned', kind: 'ride', driverPhone: 'X', driverName: 'Xavier', plate: 'TN', assignedAt: T(NOW - 6 * 60e3), when: NOW - 6 * 60e3, from: { ta: 'காட்பாடி' }, customerUid: 'u1' });
  store.set('bookings/r2', { status: 'ontrip', kind: 'ride', driverPhone: 'Y', driverName: 'Yusuf', assignedAt: T(NOW - 20 * 60e3), from: { ta: 'CMC' } });
  store.set('drivers/Y', { online: true, dev: { app: '1.0.17+' } }); store.set('live/Y', { updatedAt: T(NOW - 3 * 60e3), pwr: 'off', busy: true, bk: 'r2' });
  await run();
  const r1 = store.get('bookings/r1');
  assert.equal(r1.status, 'searching'); assert.equal(r1.driverPhone, undefined); assert.deepEqual(r1.exclude, ['X']); assert.equal(r1.reassigned.why, 'phoneoff');
  assert.equal(store.get('drivers/X').online, false, 'phone-off driver paused');
  assert.equal(store.get('bookings/r2').status, 'ontrip', 'trip untouched');
  const kinds = sent.filter(m => m.token === 'OWN').map(m => m.data.kind).sort();
  assert.ok(kinds.includes('moved') && kinds.includes('tripoff'), kinds.join());
  sent = []; NOW += 2 * 60e3; await run();
  assert.equal(sent.filter(m => m.token === 'OWN' && m.data.kind === 'tripoff').length, 0, 'trip alert once');
});
test('old app silent 10 min before pickup: not moved (its silence is not trusted); noReassign switch stops it', async () => {
  reset(); NOW = Date.parse('2026-11-27T05:00:00Z');
  drv('O', 10 * 60e3, { dev: { app: '1.0.16+' } });
  store.set('bookings/r3', { status: 'assigned', kind: 'ride', driverPhone: 'O', assignedAt: T(NOW - 12 * 60e3), when: NOW - 12 * 60e3 });
  await run(); assert.equal(store.get('bookings/r3').status, 'assigned');
  reset(); drv('N', 10 * 60e3, { dev: { app: '1.0.17+' } }); store.set('config/app', { noReassign: true });
  store.set('bookings/r4', { status: 'assigned', kind: 'ride', driverPhone: 'N', assignedAt: T(NOW - 12 * 60e3), when: NOW - 12 * 60e3 });
  await run(); assert.equal(store.get('bookings/r4').status, 'assigned');
  store.set('config/app', {}); await run(); assert.equal(store.get('bookings/r4').status, 'searching'); assert.equal(store.get('bookings/r4').reassigned.why, 'nosignal');
});

test('wake push (owner 9 Dec 2026, signal must not stop): silent data push after 4 min, spaced 6/15/30/60 min, day and night, restarts on a new signal', async () => {
  reset(); NOW = Date.parse('2026-12-08T20:00:00Z');   // 01:30 IST — night
  drv('A', 2 * 60e3); drv('W', 5 * 60e3); drv('J', 6 * 60e3, {}); store.set('live/J', { ...store.get('live/J'), busy: true, bk: 'b1' });
  drv('X', 9 * 60e3, { blocked: true }); drv('N', 9 * 60e3, { fcm: '' }); drv('P', 9 * 60e3); store.set('live/P', { ...store.get('live/P'), pwr: 'off' });
  await run();
  assert.deepEqual(wakes.map(m => m.token).sort(), ['tokJ', 'tokW'], 'silent 4+ min → woken (also on a job); fresh / blocked / no token / phone off: not');
  const m = wakes.find(x => x.token === 'tokW');
  assert.deepEqual(m.data, { type: 'wake', why: 'signal' }); assert.equal(m.android.priority, 'high'); assert.equal(m.notification, undefined, 'nothing shown, no sound'); assert.equal(m.android.notification, undefined);
  assert.equal(sent.length, 0, 'night: still no visible reminder');
  assert.equal(store.get('drivers/W').online, true); assert.equal(store.get('watch/W').wakeN, 1);
  // same silent spell: not every 2 minutes
  wakes = []; NOW += 2 * 60e3; await run(); NOW += 2 * 60e3; await run(); assert.equal(wakes.filter(x => x.token === 'tokW').length, 0, 'within 6 min: no second wake');
  NOW += 3 * 60e3; await run(); assert.equal(wakes.filter(x => x.token === 'tokW').length, 1, 'after 6 min: second wake'); assert.equal(store.get('watch/W').wakeN, 2);
  wakes = []; NOW += 10 * 60e3; await run(); assert.equal(wakes.filter(x => x.token === 'tokW').length, 0, 'third only after 15 min');
  NOW += 6 * 60e3; await run(); assert.equal(wakes.filter(x => x.token === 'tokW').length, 1); assert.equal(store.get('watch/W').wakeN, 3);
  // the phone answers → count starts again on the next silence
  wakes = []; store.set('live/W', { online: true, updatedAt: T(NOW) }); NOW += 2 * 60e3; await run(); assert.equal(wakes.filter(x => x.token === 'tokW').length, 0, 'signal is back: no wake');
  NOW += 3 * 60e3; await run(); assert.equal(wakes.filter(x => x.token === 'tokW').length, 1, 'silent again → woken at once'); assert.equal(store.get('watch/W').wakeN, 1);
  assert.equal(store.get('drivers/W').online, true, 'never switched off by a wake');
});
test('wake push: a dead push address is removed; the driver stays ON', async () => {
  reset(); drv('D', 5 * 60e3); failToken = 'tokD';
  await run(); assert.equal(wakes.length, 0); assert.equal(store.get('drivers/D').fcm, undefined); assert.equal(store.get('drivers/D').online, true);
});
