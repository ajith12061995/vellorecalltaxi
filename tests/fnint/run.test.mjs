// Cloud Functions integration tests: the REAL functions/index.js running in the Firebase emulators
// (Firestore + Functions + Auth). Run: cd tests/fnint && npm i && npm test   (needs Java). Runs in GitHub Actions.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const admin = require('firebase-admin');

const P = 'demo-vct', DRV = '+919999900002', DRV2 = '+919999900003';
admin.initializeApp({ projectId: P });
const db = admin.firestore();
const AUTH = 'http://127.0.0.1:9099', FN = `http://127.0.0.1:5001/${P}/asia-south1`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms = 20000) {        // triggers run asynchronously: poll until the effect shows
  const end = Date.now() + ms; let v;
  while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(250); }
  return v;
}
async function phoneToken(phone) {              // a real ID token from the Auth emulator for a phone login
  const k = '?key=fake';
  const s = await (await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:sendVerificationCode${k}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phoneNumber: phone, recaptchaToken: 'x' }) })).json();
  const codes = (await (await fetch(`${AUTH}/emulator/v1/projects/${P}/verificationCodes`)).json()).verificationCodes;
  const code = codes.filter(c => c.sessionInfo === s.sessionInfo)[0].code;
  const r = await (await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithPhoneNumber${k}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionInfo: s.sessionInfo, code }) })).json();
  return r.idToken;
}
async function call(name, data, token) {
  const r = await fetch(`${FN}/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify({ data }) });
  return r.json();
}
const base = o => ({ customerUid: 'u-c', custName: 'Priya', src: 'app', kind: 'ride', veh: 'sedan', fare: 190, tip: 0, pay: 'cash', when: Date.now(), ...o });

before(async () => {
  await db.doc('config/app').set({ comm: 10, fares: { sedan: { base: 60, per: 15 } } });
  await db.doc(`drivers/${DRV}`).set({ name: 'Test', veh: 'sedan', wallet: 500 });
});

after(async () => { await admin.app().delete(); });  // close connections so the run ends

test('app mode: ledger entry written, wallet not touched by the server', async () => {
  const ref = db.doc('bookings/a1');
  await ref.set(base({ status: 'ontrip', driverPhone: DRV }));
  await ref.update({ status: 'done', fareFinal: 220, fx: { trip: 200 }, comm: 20, commLocal: true });
  const l = await waitFor(async () => (await db.doc('ledger/a1').get()).data());
  assert.ok(l, 'ledger entry created');
  assert.equal(l.comm, 20); assert.equal(l.walletDelta, 0); assert.equal(l.mode, 'app'); assert.equal(l.mismatch, false);
  assert.equal((await db.doc(`drivers/${DRV}`).get()).data().wallet, 500);
});

test('server mode: full commission taken on the trip amount, app claim ignored, retry-safe', async () => {
  await db.doc('config/app').set({ serverComm: true }, { merge: true });
  const ref = db.doc('bookings/s1');
  await ref.set(base({ status: 'ontrip', driverPhone: DRV, fare: 290 }));
  // a modified app claims it already took the commission (it did not)
  await ref.update({ status: 'done', fareFinal: 340, fx: { trip: 300 }, comm: 30, commLocal: true });
  const l = await waitFor(async () => (await db.doc('ledger/s1').get()).data());
  assert.ok(l, 'ledger entry created');
  assert.equal(l.comm, 30); assert.equal(l.walletDelta, -30); assert.equal(l.mode, 'server');
  assert.equal(await waitFor(async () => { const w = (await db.doc(`drivers/${DRV}`).get()).data().wallet; return w === 470 ? w : 0; }), 470);
  // a later edit of the finished booking (rating) must not charge again
  await ref.update({ custRating: 5 });
  await sleep(3000);
  assert.equal((await db.doc(`drivers/${DRV}`).get()).data().wallet, 470);
  assert.equal((await ref.get()).data().comm, 30);
  await db.doc('config/app').set({ serverComm: false }, { merge: true });
});

test('server fare check: a lowered app fare is corrected to the price list; a right one is left alone', async () => {
  await db.doc('bookings/f1').set(base({ status: 'searching', km: 10, fare: 20 }));
  await db.doc('bookings/f2').set(base({ status: 'searching', km: 10, fare: 205 }));
  assert.equal(await waitFor(async () => (await db.doc('bookings/f1').get()).data().fareFlag), 'corrected');
  const f1 = (await db.doc('bookings/f1').get()).data();
  assert.equal(f1.fare, 190); assert.equal(f1.fareWas, 20);           // 60 + 15 × 8.5 = 187.5 → ₹190
  await sleep(1500);
  const f2 = (await db.doc('bookings/f2').get()).data();
  assert.equal(f2.fareFlag, undefined); assert.equal(f2.fare, 205);
  // a faked 1 km for a 7 km trip: the straight line counts
  await db.doc('bookings/f3').set(base({ customerUid: 'u-f3', status: 'searching', km: 1, fare: 60, from: { lat: 12.9165, lon: 79.1325 }, to: { lat: 12.9716, lon: 79.1588 } }));
  const f3 = await waitFor(async () => { const d = (await db.doc('bookings/f3').get()).data(); return d.fareFlag ? d : null; });
  assert.equal(f3.fareFlag, 'corrected'); assert.ok(f3.km > 7.5 && f3.fare > 150, JSON.stringify([f3.km, f3.fare]));
});

test('server fare check: rental and outstation app bookings — lowered fare corrected, cheap extra rates fixed, honest left alone', async () => {
  await db.doc('bookings/rt1').set(base({ customerUid: 'u-rt1', kind: 'rental', status: 'searching', km: 40, hrs: 4, fare: 99, tariff: { t: 'rent', h: 4, km: 40, price: 99, xkm: 13, xhr: 170 } }));
  await db.doc('bookings/rt2').set(base({ customerUid: 'u-rt2', kind: 'rental', status: 'searching', km: 40, hrs: 4, fare: 1149, tariff: { t: 'rent', h: 4, km: 40, price: 1149, xkm: 1, xhr: 1 } }));
  const tar = { t: 'out', otype: 'one', km: 140, days: 1, rate: 12, bata: 300, min1: 80, mind: 250, daykm: 400, longKm: 400, longPct: 0 };
  const VC = { from: { lat: 12.9165, lon: 79.1325 }, to: { lat: 13.0827, lon: 80.2707 } };
  await db.doc('bookings/ot1').set(base({ customerUid: 'u-ot1', kind: 'outstation', otype: 'one', status: 'searching', km: 140, fare: 300, tariff: tar, ...VC }));
  await db.doc('bookings/ot2').set(base({ customerUid: 'u-ot2', kind: 'outstation', otype: 'one', status: 'searching', km: 140, fare: 1980, tariff: tar, ...VC }));
  const r1 = await waitFor(async () => { const d = (await db.doc('bookings/rt1').get()).data(); return d.fareFlag ? d : null; });
  assert.equal(r1.fareFlag, 'corrected'); assert.equal(r1.fare, 1149); assert.equal(r1.tariff.price, 1149); assert.equal(r1.fareWas, 99);
  const r2 = await waitFor(async () => { const d = (await db.doc('bookings/rt2').get()).data(); return d.tariffFixed ? d : null; });
  assert.equal(r2.fare, 1149); assert.equal(r2.fareFlag, undefined); assert.equal(r2.tariff.xkm, 13); assert.equal(r2.tariff.xhr, 170);
  const o1 = await waitFor(async () => { const d = (await db.doc('bookings/ot1').get()).data(); return d.fareFlag ? d : null; });
  assert.equal(o1.fare, 1980); assert.equal(o1.tariff.rate, 12);
  await sleep(1500);
  const o2 = (await db.doc('bookings/ot2').get()).data();
  assert.equal(o2.fareFlag, undefined); assert.equal(o2.tariffFixed, undefined); assert.equal(o2.fare, 1980);
});

test('booking limits: a 4th open booking from the same customer is cancelled by the server', async () => {
  for (const id of ['l1', 'l2', 'l3']) await db.doc(`bookings/${id}`).set(base({ customerUid: 'u-spam', status: 'searching', km: 3, fare: 100 }));
  assert.ok(await waitFor(async () => ((await db.doc('limits/u-spam').get()).data() || { open: [] }).open.length === 3), 'three counted');
  await db.doc('bookings/l4').set(base({ customerUid: 'u-spam', status: 'searching', km: 3, fare: 100 }));
  const l4 = await waitFor(async () => { const d = (await db.doc('bookings/l4').get()).data(); return d.status === 'cancelled' ? d : null; });
  assert.ok(l4, 'l4 cancelled'); assert.equal(l4.cancelReason, 'limit'); assert.equal(l4.limitWhy, 'open');
  for (const id of ['l1', 'l2', 'l3']) assert.equal((await db.doc(`bookings/${id}`).get()).data().status, 'searching');
  // after one finishes, a new one is allowed
  await db.doc('bookings/l1').update({ status: 'cancelled', cancelReason: 'customer' });
  await db.doc('bookings/l5').set(base({ customerUid: 'u-spam', status: 'searching', km: 3, fare: 100 }));
  await sleep(3000);
  assert.equal((await db.doc('bookings/l5').get()).data().status, 'searching');
});

test('commission is never taken below the booked fare', async () => {
  await db.doc('config/app').set({ serverComm: true }, { merge: true });
  await db.doc(`drivers/${DRV2}`).set({ name: 'T2', veh: 'sedan', wallet: 500 });
  const ref = db.doc('bookings/c1');
  await ref.set(base({ status: 'ontrip', driverPhone: DRV2, fare: 300 }));
  await ref.update({ status: 'done', fareFinal: 120, fx: { trip: 100 } });   // a modified app reports a lower bill
  const l = await waitFor(async () => (await db.doc('ledger/c1').get()).data());
  assert.equal(l.comm, 30); assert.equal(l.trip, 300);
  await db.doc('config/app').set({ serverComm: false }, { merge: true });
});

test('verifyPin: right driver + right PIN starts the trip; wrong PIN counted; other driver refused; 5 wrong locks', async () => {
  const ref = db.doc('bookings/p1');
  await ref.set(base({ status: 'assigned', driverPhone: DRV }));
  await db.doc('bookings/p1/private/pin').set({ pin: '4321' });
  const t1 = await phoneToken(DRV), t2 = await phoneToken(DRV2);
  assert.equal((await call('verifyPin', { bookingId: 'p1', pin: '1111' }, t1)).result.ok, false);
  assert.equal((await ref.get()).data().pinFails, 1);
  assert.equal((await call('verifyPin', { bookingId: 'p1', pin: '4321' }, t2)).error.status, 'PERMISSION_DENIED');
  assert.equal((await call('verifyPin', { bookingId: 'p1', pin: '4321' })).error.status, 'INVALID_ARGUMENT');
  assert.equal((await call('verifyPin', { bookingId: 'p1', pin: '4321' }, t1)).result.ok, true);
  assert.equal((await ref.get()).data().status, 'ontrip');
  // lock after 5 wrong tries
  const r2 = db.doc('bookings/p2');
  await r2.set(base({ status: 'assigned', driverPhone: DRV }));
  await db.doc('bookings/p2/private/pin').set({ pin: '9999' });
  for (let i = 0; i < 5; i++) await call('verifyPin', { bookingId: 'p2', pin: '0000' }, t1);
  assert.equal((await call('verifyPin', { bookingId: 'p2', pin: '9999' }, t1)).error.status, 'RESOURCE_EXHAUSTED');
  assert.equal((await r2.get()).data().status, 'assigned');
});

test('deleteMyAccount: customer data removed, trips kept without name/number; refused with an active ride; driver → office request', async () => {
  const CP = '+919999900011', tok = await phoneToken(CP);
  const uid = JSON.parse(Buffer.from(tok.split('.')[1], 'base64url').toString()).user_id;
  await db.doc(`users/${uid}`).set({ name: 'Ravi', phone: CP });
  await db.doc('bookings/d1').set(base({ customerUid: uid, custName: 'Ravi', custPhone: CP, status: 'searching' }));
  await db.doc('bookings/d1/chat/m1').set({ from: 'c', text: 'hi' });
  await db.doc('bookings/d1/private/contact').set({ custPhone: CP });
  assert.equal((await call('deleteMyAccount', {}, tok)).result.why, 'active');
  assert.ok((await db.doc(`users/${uid}`).get()).exists, 'nothing deleted while active');
  await db.doc('bookings/d1').update({ status: 'done' });
  const r = (await call('deleteMyAccount', {}, tok)).result;
  assert.equal(r.ok, true); assert.equal(r.bookings, 1);
  const b = (await db.doc('bookings/d1').get()).data();
  assert.equal(b.custName, 'Deleted user'); assert.equal(b.custPhone, undefined); assert.equal(b.fare, 190);
  assert.equal((await db.doc(`users/${uid}`).get()).exists, false);
  assert.equal((await db.doc('bookings/d1/chat/m1').get()).exists, false);
  assert.equal((await db.doc('bookings/d1/private/contact').get()).exists, false);
  await assert.rejects(admin.auth().getUser(uid));
  const dt = await phoneToken(DRV);
  assert.equal((await call('deleteMyAccount', {}, dt)).result.queued, true);
  assert.equal((await db.doc(`deletionRequests/${DRV}`).get()).data().status, 'pending');
});

test('purgeDriver: owner only; refused on a ride / with wallet money; backup copy first; everything of that driver removed, others kept', async () => {
  const OWN = '+919999900050', STF = '+919999900051', PD = '+919999900060', OTHER = '+919999900061';
  await db.doc(`staff/${OWN}`).set({ name: 'Owner', role: 'owner' });
  await db.doc(`staff/${STF}`).set({ name: 'Staff', role: 'staff' });
  const dTok = await phoneToken(PD), dUid = JSON.parse(Buffer.from(dTok.split('.')[1], 'base64url').toString()).user_id;
  await db.doc(`drivers/${PD}`).set({ name: 'Subbu', veh: 'auto', wallet: 0, consent: { v: '1', name: 'Subbu' } });
  await db.doc(`live/${PD}`).set({ online: false });
  await db.doc(`driverApps/${PD}`).set({ status: 'approved', files: ['dl'] });
  await db.doc(`driverApps/${PD}/files/dl`).set({ data: 'data:image/jpeg;base64,xx' });
  await db.doc('bookings/pd1').set(base({ driverPhone: PD, status: 'assigned' }));
  await db.doc('bookings/pd1/chat/m1').set({ from: 'd', text: 'coming' });
  await db.doc('bookings/pd2').set(base({ driverPhone: PD, status: 'done' }));
  await db.doc('bookings/pd3').set(base({ driverPhone: OTHER, status: 'done' }));
  await db.doc('ledger/pd2').set({ driverPhone: PD, comm: 19 });
  await db.doc('ledger/pd3').set({ driverPhone: OTHER, comm: 19 });
  await db.doc('recharges/r1').set({ driverPhone: PD, amt: 100, status: 'approved' });
  await db.doc('tickets/t1').set({ uid: dUid, type: 'sos' });
  await db.doc('tickets/t2').set({ uid: 'someone-else', type: 'complaint' });
  const own = await phoneToken(OWN), stf = await phoneToken(STF);
  assert.ok((await call('purgeDriver', { phone: PD, confirm: PD.slice(-4) }, stf)).error, 'staff cannot');
  assert.ok((await call('purgeDriver', { phone: PD, confirm: '0000' }, own)).error, 'wrong confirm digits');
  assert.equal((await call('purgeDriver', { phone: PD, confirm: PD.slice(-4) }, own)).result.why, 'active');
  await db.doc('bookings/pd1').update({ status: 'cancelled' });
  await db.doc(`drivers/${PD}`).update({ wallet: -40 });
  const w = (await call('purgeDriver', { phone: PD, confirm: PD.slice(-4) }, own)).result;
  assert.equal(w.why, 'wallet'); assert.equal(w.wallet, -40);
  assert.ok((await db.doc(`drivers/${PD}`).get()).exists, 'nothing deleted when refused');
  const r = (await call('purgeDriver', { phone: PD, confirm: PD.slice(-4), force: true }, own)).result;
  assert.equal(r.ok, true); assert.equal(r.trips, 2); assert.equal(r.ledger, 1); assert.equal(r.recharges, 1); assert.equal(r.tickets, 1); assert.equal(r.docs, 1);
  for (const p of [`drivers/${PD}`, `live/${PD}`, `driverApps/${PD}`, `driverApps/${PD}/files/dl`, 'bookings/pd1', 'bookings/pd1/chat/m1', 'bookings/pd2', 'ledger/pd2', 'recharges/r1', 'tickets/t1'])
    assert.equal((await db.doc(p).get()).exists, false, p + ' removed');
  for (const p of ['bookings/pd3', 'ledger/pd3', 'tickets/t2', `drivers/${DRV}`]) assert.ok((await db.doc(p).get()).exists, p + ' kept');
  await assert.rejects(admin.auth().getUser(dUid));
  const bk = await db.collection(`purgeBackups/${r.backup}/items`).get();
  assert.equal(bk.size, r.total); assert.ok(bk.docs.some(d => d.data().path === `drivers/${PD}` && d.data().data.name === 'Subbu'), 'backup holds the driver');
  assert.equal((await call('purgeDriver', { phone: PD, confirm: PD.slice(-4) }, own)).result.why, 'none');
});

test('station fixed fare: a matching app ride at the fixed price is left alone; below it is raised', async () => {
  const KAT = { lat: 12.9716, lon: 79.1376 }, CMC = { lat: 12.9246, lon: 79.1356 };
  await db.doc('config/app').set({ grow: { stf: [{ a: { k: 'katpadi', ...KAT }, b: { k: 'cmc', ...CMC }, veh: 'sedan', fare: 150, both: true }] } }, { merge: true });
  await db.doc('bookings/st1').set(base({ customerUid: 'u-st1', status: 'searching', veh: 'sedan', fare: 150, km: 6.5, from: KAT, to: CMC, tariff: { t: 'local', fixed: true } }));
  await db.doc('bookings/st2').set(base({ customerUid: 'u-st2', status: 'searching', veh: 'sedan', fare: 90, km: 6.5, from: CMC, to: KAT, tariff: { t: 'local', fixed: true } }));
  const b2 = await waitFor(async () => { const d = (await db.doc('bookings/st2').get()).data(); return d.fareFlag ? d : null; });
  assert.equal(b2.fare, 150); assert.equal(b2.fareFlag, 'corrected');
  await sleep(1500);
  const b1 = (await db.doc('bookings/st1').get()).data();
  assert.equal(b1.fare, 150); assert.ok(!b1.fareFlag, 'fixed fare not flagged as below the price list');
  await db.doc('config/app').set({ grow: { stf: [] } }, { merge: true });
});

test('referral: first finished ride credits both; discount held at booking, back on cancel, paid to the driver when done', async () => {
  const A = '+919888800001', B = '+919888800002';
  for (const [uid, phoneNumber] of [['u-refA', A], ['u-refB', B]]) { try { await admin.auth().createUser({ uid, phoneNumber }); } catch (e) { /* exists */ } }
  await db.doc('config/app').set({ grow: { ref: { on: true, amt: 30 } } }, { merge: true });
  await db.doc('users/u-refB').set({ name: 'B', refBy: A });
  // B's first ride done → both get ₹30
  const r1 = db.doc('bookings/rf1');
  await r1.set(base({ customerUid: 'u-refB', status: 'ontrip', driverPhone: DRV, fare: 150 }));
  await r1.update({ status: 'done', fareFinal: 150 });
  const ca = await waitFor(async () => (await db.doc(`credits/${A}`).get()).data());
  assert.equal(ca && ca.bal, 30); assert.equal((await db.doc(`credits/${B}`).get()).data().bal, 30);
  assert.ok((await db.doc('referrals/u-refB').get()).exists);
  // a second ride never pays again
  const r2 = db.doc('bookings/rf2');
  await r2.set(base({ customerUid: 'u-refB', status: 'ontrip', driverPhone: DRV, fare: 150 }));
  await r2.update({ status: 'done', fareFinal: 150 });
  await sleep(2500);
  assert.equal((await db.doc(`credits/${A}`).get()).data().bal, 30, 'paid once');
  // B books with a ₹50 discount: only the ₹30 credit is held
  const d1 = db.doc('bookings/rd1');
  await d1.set(base({ customerUid: 'u-refB', status: 'searching', fare: 150, disc: 50, tariff: { t: 'local' } }));
  const h = await waitFor(async () => { const d = (await d1.get()).data(); return d.discHeld != null ? d : null; });
  assert.equal(h.disc, 30); assert.equal(h.discHeld, true); assert.equal((await db.doc(`credits/${B}`).get()).data().bal, 0);
  // cancelled → credit back
  await d1.update({ status: 'cancelled', cancelReason: 'customer' });
  assert.equal(await waitFor(async () => { const x = (await db.doc(`credits/${B}`).get()).data().bal; return x === 30 ? x : 0; }), 30);
  // book again, done → the driver gets the ₹30 in the wallet, once
  const w0 = (await db.doc(`drivers/${DRV}`).get()).data().wallet;
  const d2 = db.doc('bookings/rd2');
  await d2.set(base({ customerUid: 'u-refB', status: 'searching', fare: 150, disc: 30, tariff: { t: 'local' } }));
  await waitFor(async () => (await d2.get()).data().discHeld === true);
  await d2.update({ status: 'ontrip', driverPhone: DRV });
  await d2.update({ status: 'done', fareFinal: 150 });
  const paid = await waitFor(async () => (await d2.get()).data().discPaid === true);
  assert.ok(paid, 'driver paid the discount');
  const lg = await waitFor(async () => (await db.doc('ledger/rd2').get()).data());   // the commission entry (server mode may take commission too)
  await sleep(500);
  const w1 = (await db.doc(`drivers/${DRV}`).get()).data().wallet;
  assert.equal(Math.round(w1 - w0), 30 + (lg.walletDelta || 0), 'wallet: + the ₹30 discount, ± the normal commission entry');
  assert.ok((await db.doc('ledger/disc_rd2').get()).exists);
  // a booking with no credit gets no discount
  const d3 = db.doc('bookings/rd3');
  await d3.set(base({ customerUid: 'u-refB', status: 'searching', fare: 150, disc: 30, tariff: { t: 'local' } }));
  const h3 = await waitFor(async () => { const d = (await d3.get()).data(); return d.discHeld != null ? d : null; });
  assert.equal(h3.disc, 0); assert.equal(h3.discHeld, false);
  await db.doc('config/app').set({ grow: { ref: { on: false, amt: 30 } } }, { merge: true });
});

test('GPS meter: the server re-measures the uploaded route and flags a driver who billed more km', async () => {
  const M = require('../../core/meter.js');
  const s = M.fresh(); let t = 1.7e12;
  for (let i = 0; i <= 200; i++) { M.add(s, { lat: 12.9716 - i * 0.000225, lon: 79.1376, t, acc: 8 }); t += 3000; }   // ~5 km straight south
  const km = M.km(s);
  for (const [id, billed] of [['gm1', km], ['gm2', km + 2]]) {
    const ref = db.doc(`bookings/${id}`);
    await ref.set(base({ customerUid: 'u-' + id, status: 'ontrip', driverPhone: DRV, km: 5, tariff: { t: 'local', mode: 'meter' } }));
    for (let i = 0; i < s.pts.length; i += 60) await db.doc(`bookings/${id}/track/c${String(i / 60).padStart(3, '0')}`).set({ n: i / 60, t0: s.t0, p: s.pts.slice(i, i + 60).join(';'), src: 'app' });
    await ref.update({ status: 'done', fareFinal: 200, fx: { km: billed, gps: { km: billed, mock: 0, src: 'app' } } });
  }
  const g1 = await waitFor(async () => { const d = (await db.doc('bookings/gm1').get()).data(); return d.meterSrv ? d : null; }, 60000);
  assert.ok(Math.abs(g1.meterSrv.km - km) < 0.05, JSON.stringify(g1.meterSrv)); assert.ok(!g1.meterFlag, 'honest bill: no flag');
  const g2 = await waitFor(async () => { const d = (await db.doc('bookings/gm2').get()).data(); return d.meterSrv ? d : null; }, 60000);
  assert.equal(g2.meterFlag, 'high');
});

test('coupons: valid code held once per customer, given back on cancel, paid to the driver when done; bad codes explained', async () => {
  const U = 'u-cp1';
  await db.doc('coupons/VELLORE50').set({ on: true, type: 'amt', val: 50, max: 0, min: 100, limit: 2, used: 0, until: 0, first: false });
  const r1 = db.doc('bookings/cp1');
  await r1.set(base({ customerUid: U, status: 'searching', fare: 150, coupon: 'VELLORE50', disc: 50, tariff: { t: 'local' } }));
  const h = await waitFor(async () => { const d = (await r1.get()).data(); return d.discHeld != null ? d : null; });
  assert.equal(h.disc, 50); assert.equal(h.discSrc, 'coupon'); assert.equal((await db.doc('coupons/VELLORE50').get()).data().used, 1);
  // same customer again → refused (one use each)
  const r2 = db.doc('bookings/cp2');
  await r2.set(base({ customerUid: U, status: 'searching', fare: 150, coupon: 'VELLORE50', disc: 50, tariff: { t: 'local' } }));
  const h2 = await waitFor(async () => { const d = (await r2.get()).data(); return d.discHeld != null ? d : null; });
  assert.equal(h2.disc, 0); assert.equal(h2.couponWhy, 'used');
  // cancel the first → the use comes back, then the same customer can use it again
  await r1.update({ status: 'cancelled', cancelReason: 'customer' });
  assert.equal(await waitFor(async () => { const u = (await db.doc('coupons/VELLORE50').get()).data().used; return u === 0 ? 'zero' : null; }), 'zero');
  assert.ok(!(await db.doc(`couponUses/VELLORE50_${U}`).get()).exists);
  // under the minimum fare → refused with the reason
  const r3 = db.doc('bookings/cp3');
  await r3.set(base({ customerUid: 'u-cp3', status: 'searching', fare: 80, coupon: 'VELLORE50', disc: 50, tariff: { t: 'local' } }));
  const h3 = await waitFor(async () => { const d = (await r3.get()).data(); return d.discHeld != null ? d : null; });
  assert.equal(h3.couponWhy, 'min');
  // a valid ride done → the driver gets the ₹50
  const r4 = db.doc('bookings/cp4');
  await r4.set(base({ customerUid: 'u-cp4', status: 'searching', fare: 150, coupon: 'VELLORE50', disc: 50, tariff: { t: 'local' } }));
  await waitFor(async () => (await r4.get()).data().discHeld === true);
  await r4.update({ status: 'ontrip', driverPhone: DRV }); await r4.update({ status: 'done', fareFinal: 150 });
  assert.ok(await waitFor(async () => (await r4.get()).data().discPaid === true));
  assert.equal((await db.doc('ledger/disc_cp4').get()).data().kind, 'coupon-discount');
});

test('walletOp: owner only; a recharge credited once with a ledger line; one UTR never twice; bonus once a day; + / − needs a reason', async () => {
  const OWN = '+919999900070', STF = '+919999900071', WD = '+919999900072', IST = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
  await db.doc(`staff/${OWN}`).set({ name: 'Owner', role: 'owner' });
  await db.doc(`staff/${STF}`).set({ name: 'Staff', role: 'staff' });
  await db.doc(`drivers/${WD}`).set({ name: 'Wally', veh: 'auto', wallet: 100 });
  await db.doc('config/app').set({ grow: { bonus: { on: true, rides: 1, amt: 40 } } }, { merge: true });
  await db.doc('recharges/u_901234567890').set({ driverPhone: WD, amt: 700, utr: '901234567890', status: 'pending', date: Date.now() });
  await db.doc('recharges/oldW1').set({ driverPhone: WD, amt: 700, utr: '901234567890', status: 'pending', date: Date.now() });
  const oTok = await phoneToken(OWN), sTok = await phoneToken(STF), dTok = await phoneToken(WD);
  const w = async () => (await db.doc(`drivers/${WD}`).get()).data().wallet;
  // not the owner → refused, nothing moves
  for (const t of [sTok, dTok, null]) { const r = await call('walletOp', { kind: 'recharge', rechargeId: 'u_901234567890' }, t); assert.ok(r.error, 'refused without owner'); }
  assert.equal(await w(), 100);
  // owner approves: wallet + ledger + lock, once
  const a1 = await call('walletOp', { kind: 'recharge', rechargeId: 'u_901234567890' }, oTok);
  assert.equal(a1.result.ok, true); assert.equal(a1.result.amt, 700); assert.equal(await w(), 800);
  const l1 = (await db.doc('ledger/rch_u_901234567890').get()).data();
  assert.equal(l1.type, 'recharge'); assert.equal(l1.amt, 700); assert.equal(l1.walletDelta, 700); assert.equal(l1.utr, '901234567890'); assert.equal(l1.by, OWN);
  assert.equal((await db.doc('recharges/u_901234567890').get()).data().status, 'approved');
  assert.equal((await db.doc('utrs/901234567890').get()).data().rechargeId, 'u_901234567890');
  const a2 = await call('walletOp', { kind: 'recharge', rechargeId: 'u_901234567890' }, oTok);
  assert.equal(a2.result.ok, false); assert.equal(a2.result.why, 'done'); assert.equal(await w(), 800);
  // the same UTR on another (older) request: not credited, rejected by itself
  const a3 = await call('walletOp', { kind: 'recharge', rechargeId: 'oldW1' }, oTok);
  assert.equal(a3.result.why, 'dup-utr'); assert.equal(await w(), 800);
  const o1 = (await db.doc('recharges/oldW1').get()).data(); assert.equal(o1.status, 'rejected'); assert.equal(o1.why, 'dup-utr');
  assert.equal((await db.doc('ledger/rch_oldW1').get()).exists, false);
  // two approvals at the same moment: still one credit
  await db.doc('recharges/u_911234567890').set({ driverPhone: WD, amt: 300, utr: '911234567890', status: 'pending', date: Date.now() });
  const both = await Promise.all([1, 2].map(() => call('walletOp', { kind: 'recharge', rechargeId: 'u_911234567890' }, oTok)));
  assert.equal(both.filter(x => x.result && x.result.ok).length, 1); assert.equal(await w(), 1100);
  // unknown request / bad kind
  assert.equal((await call('walletOp', { kind: 'recharge', rechargeId: 'nope' }, oTok)).result.why, 'no-recharge');
  assert.equal((await call('walletOp', { kind: 'gift', driverPhone: WD }, oTok)).result.why, 'bad-kind');
  // bonus: amount from the settings, once a day
  const b1 = await call('walletOp', { kind: 'bonus', driverPhone: WD, amt: 9999 }, oTok);
  assert.equal(b1.result.ok, true); assert.equal(b1.result.amt, 40); assert.equal(await w(), 1140);
  assert.equal((await db.doc(`ledger/bonus_${WD}_${IST}`).get()).data().amt, 40);
  assert.equal((await db.doc(`drivers/${WD}`).get()).data().bonusPaid, IST);
  assert.equal((await call('walletOp', { kind: 'bonus', driverPhone: WD }, oTok)).result.why, 'paid-today'); assert.equal(await w(), 1140);
  // + / −: needs a reason, whole rupees, at most 20,000
  assert.equal((await call('walletOp', { kind: 'adjust', driverPhone: WD, amt: -50, reason: '' }, oTok)).result.why, 'reason');
  assert.equal((await call('walletOp', { kind: 'adjust', driverPhone: WD, amt: 10.5, reason: 'toll' }, oTok)).result.why, 'bad-amount');
  assert.equal((await call('walletOp', { kind: 'adjust', driverPhone: WD, amt: 25000, reason: 'toll' }, oTok)).result.why, 'bad-amount');
  const j = await call('walletOp', { kind: 'adjust', driverPhone: WD, amt: -50, reason: 'Toll refund wrong' }, oTok);
  assert.equal(j.result.ok, true); assert.equal(await w(), 1090);
  const lj = (await db.doc(`ledger/${j.result.ledgerId}`).get()).data(); assert.equal(lj.type, 'adjust'); assert.equal(lj.amt, -50); assert.equal(lj.reason, 'Toll refund wrong');
  assert.equal((await call('walletOp', { kind: 'adjust', driverPhone: '+919999999990', amt: 5, reason: 'x y z' }, oTok)).result.why, 'no-driver');
});

test('loginCheck: driver app refuses unknown / blocked numbers before any SMS; 5 an hour per number and per device; nativeLogin swaps a phone token', async () => {
  const LD = '+919999900080', LB = '+919999900081', LA = '+919999900082';
  await db.doc(`drivers/${LD}`).set({ name: 'Login', veh: 'auto', wallet: 0 });
  await db.doc(`drivers/${LB}`).set({ name: 'Blocked', veh: 'auto', wallet: 0, blocked: true, blockWhy: 'Insurance expired' });
  await db.doc(`driverApps/${LA}`).set({ status: 'pending' });
  const c = async d => (await call('loginCheck', d)).result;
  assert.deepEqual(await c({ phone: '12345', app: 'driver' }), { ok: false, why: 'invalid-phone' });
  const u = await c({ phone: '9999900083', app: 'driver', dev: 'devA' }); assert.equal(u.why, 'unregistered'); assert.match(u.office, /^\d{10}$/);
  const bl = await c({ phone: '9999900081', app: 'driver', dev: 'devA' }); assert.equal(bl.why, 'blocked'); assert.equal(bl.reason, 'Insurance expired');
  assert.equal((await c({ phone: '9999900082', app: 'driver', dev: 'devB' })).ok, true, 'an applicant may log in');
  for (let i = 0; i < 5; i++) assert.equal((await c({ phone: '9999900080', app: 'driver', dev: 'devC' + i })).ok, true);
  const r6 = await c({ phone: '9999900080', app: 'driver', dev: 'devZ' }); assert.equal(r6.why, 'rate'); assert.ok(r6.wait > 3000);
  for (let i = 0; i < 5; i++) assert.equal((await c({ phone: '98765000' + (10 + i), app: 'customer', dev: 'devSame' })).ok, true);
  assert.equal((await c({ phone: '9876500020', app: 'customer', dev: 'devSame' })).why, 'rate', 'same device, 6th number');
  assert.equal((await c({ phone: '9876500020', app: 'customer', dev: 'devOther' })).ok, true);
  const rate = (await db.doc('otpRate/+919999900080').get()).data(); assert.equal(rate.t.length, 5);
  // instant verification: a phone ID token → a custom token for the same user
  const tok = await phoneToken('+919999900084'), uid = JSON.parse(Buffer.from(tok.split('.')[1], 'base64url').toString()).user_id;
  const nl = await call('nativeLogin', { idToken: tok }); assert.ok(nl.result && nl.result.token, JSON.stringify(nl));
  assert.equal(JSON.parse(Buffer.from(nl.result.token.split('.')[1], 'base64url').toString()).uid, uid);
  assert.ok((await call('nativeLogin', { idToken: 'junk' })).error, 'a bad token is refused');
});

test('WhatsApp OTP: off → via none (SMS fallback); otpVerify: wrong / right → custom token for the phone user; 5 wrong ends it', async () => {
  const { createHash } = await import('crypto');
  const r0 = (await call('waOtpSend', { phone: '9999900090', app: 'customer', dev: 'wa1' })).result;
  assert.equal(r0.ok, true); assert.equal(r0.via, 'none', 'WhatsApp OTP is off in waConfig → the app uses SMS');
  const ph = '+919999900091', salt = 'abc123', put = async (x = {}) => db.doc(`otps/${ph}`).set({ h: createHash('sha256').update(salt + ':246810').digest('hex'), salt, exp: Date.now() + 300e3, tries: 0, ...x });
  await put();
  const w = (await call('otpVerify', { phone: '9999900091', code: '111111' })).result; assert.equal(w.why, 'wrong'); assert.equal(w.left, 4);
  assert.equal((await db.doc(`otps/${ph}`).get()).data().tries, 1);
  const ok = (await call('otpVerify', { phone: '9999900091', code: '246810' })).result; assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal((await db.doc(`otps/${ph}`).get()).exists, false, 'used once');
  const uid = JSON.parse(Buffer.from(ok.token.split('.')[1], 'base64url').toString()).uid;
  assert.equal((await admin.auth().getUser(uid)).phoneNumber, ph);
  assert.equal((await call('otpVerify', { phone: '9999900091', code: '246810' })).result.why, 'no-otp', 'not twice');
  await put({ tries: 4 }); assert.equal((await call('otpVerify', { phone: '9999900091', code: '000000' })).result.why, 'too-many');
  assert.equal((await db.doc(`otps/${ph}`).get()).exists, false);
  await put({ exp: Date.now() - 1 }); assert.equal((await call('otpVerify', { phone: '9999900091', code: '246810' })).result.why, 'expired');
});
