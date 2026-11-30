// Firestore security rules tests (v2). Run: cd tests/rules && npm i && npm test   (needs Java for the emulator)
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc, collection, serverTimestamp, increment, getDocs, query, where, writeBatch, runTransaction } from 'firebase/firestore';
import { readFileSync } from 'node:fs';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

let env;
const OWNER = '+918220201462', STAFF = '+919000000009', DRV = '+919999900002', DRV2 = '+919999900003', CUST = 'u-cust', CPH = '+919999900001';
const as = {
  owner: () => env.authenticatedContext('u-owner', { phone_number: OWNER }).firestore(),
  staff: () => env.authenticatedContext('u-staff', { phone_number: STAFF }).firestore(),
  drv: () => env.authenticatedContext('u-drv', { phone_number: DRV }).firestore(),
  drv2: () => env.authenticatedContext('u-drv2', { phone_number: DRV2 }).firestore(),
  cust: () => env.authenticatedContext(CUST, { phone_number: CPH }).firestore(),
  other: () => env.authenticatedContext('u-other', { phone_number: '+919888888888' }).firestore(),
  google: () => env.authenticatedContext('u-google', {}).firestore(),
  anon: () => env.unauthenticatedContext().firestore(),
};
const booking = o => ({ customerUid: CUST, custName: 'Priya', custPhone: CPH, src: 'app', kind: 'ride', veh: 'sedan', fare: 190, tip: 0, pay: 'cash', status: 'searching', when: Date.now(), ...o });
async function seed(fn) { await env.withSecurityRulesDisabled(async c => fn(c.firestore())); }

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-vct', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8080 } });
});
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await seed(async db => {
    await setDoc(doc(db, 'staff', OWNER), { role: 'owner' });
    await setDoc(doc(db, 'staff', STAFF), { role: 'staff' });
    await setDoc(doc(db, 'drivers', DRV), { name: 'Test', veh: 'sedan', wallet: 500, online: false });
    await setDoc(doc(db, 'drivers', DRV2), { name: 'Two', veh: 'sedan', wallet: 500, online: false, blocked: true });
    await setDoc(doc(db, 'config', 'app'), { comm: 10 });
    await setDoc(doc(db, 'bookings', 'b1'), booking());
    await setDoc(doc(db, 'bookings', 'b2'), booking({ status: 'assigned', driverPhone: DRV }));
    await setDoc(doc(db, 'bookings', 'b3'), booking({ status: 'ontrip', driverPhone: DRV }));
    await setDoc(doc(db, 'bookings', 'b4'), booking({ status: 'done', driverPhone: DRV }));
    await setDoc(doc(db, 'recharges', 'r1'), { driverPhone: DRV, amt: 300, status: 'pending' });
  });
});

// ---- customers
test('customer creates a valid booking', async () => { await assertSucceeds(addDoc(collection(as.cust(), 'bookings'), booking({ tariff: { t: 'local' }, pinSalt: 'x', pinHash: 'y' }))); });
test('customer cannot create a booking for someone else', async () => { await assertFails(addDoc(collection(as.cust(), 'bookings'), booking({ customerUid: 'u-x' }))); });
test('customer cannot create with fare 0 or huge tip', async () => {
  await assertFails(addDoc(collection(as.cust(), 'bookings'), booking({ fare: 0 })));
  await assertFails(addDoc(collection(as.cust(), 'bookings'), booking({ tip: 5000 })));
});
test('customer bookings must say src app and cannot pre-set server fields (fare check / limits)', async () => {
  await assertFails(addDoc(collection(as.cust(), 'bookings'), booking({ src: 'phone' })));
  const { src, ...noSrc } = booking(); await assertFails(addDoc(collection(as.cust(), 'bookings'), noSrc));
  await assertFails(addDoc(collection(as.cust(), 'bookings'), booking({ fareFlag: 'corrected' })));
  await assertFails(addDoc(collection(as.cust(), 'bookings'), booking({ fareWas: 1 })));
  await assertFails(addDoc(collection(as.cust(), 'bookings'), booking({ tariffFixed: true })));
});
test('deletion requests: written only by the server; office reads them, drivers cannot', async () => {
  await assertFails(setDoc(doc(as.drv(), 'deletionRequests', DRV), { status: 'pending' }));
  await assertFails(getDoc(doc(as.drv(), 'deletionRequests', DRV)));
  await assertSucceeds(getDoc(doc(as.owner(), 'deletionRequests', DRV)));
});
test('limits are server-only', async () => {
  await assertFails(setDoc(doc(as.cust(), 'limits', CUST), { open: [], n: 0 }));
  await assertFails(getDoc(doc(as.cust(), 'limits', CUST)));
});
test('customer cannot create a booking already assigned / with final fare', async () => {
  await assertFails(addDoc(collection(as.cust(), 'bookings'), booking({ driverPhone: DRV })));
  await assertFails(addDoc(collection(as.cust(), 'bookings'), booking({ fareFinal: 1 })));
});
test('blocked customer cannot book; can read only own block entry', async () => {
  await seed(db => setDoc(doc(db, 'blocked', CPH), { by: OWNER }));
  await assertFails(addDoc(collection(as.cust(), 'bookings'), booking()));
  await assertSucceeds(getDoc(doc(as.cust(), 'blocked', CPH)));
  await assertFails(getDoc(doc(as.other(), 'blocked', CPH)));
});
test('google-login customer (no phone) can still book', async () => {
  await assertSucceeds(addDoc(collection(env.authenticatedContext('u-g', {}).firestore(), 'bookings'), booking({ customerUid: 'u-g' })));
});
test('customer can add tip up to 300, cancel before trip, not after it starts', async () => {
  await assertSucceeds(updateDoc(doc(as.cust(), 'bookings', 'b1'), { tip: 50 }));
  await assertFails(updateDoc(doc(as.cust(), 'bookings', 'b1'), { tip: 500 }));
  await assertSucceeds(updateDoc(doc(as.cust(), 'bookings', 'b2'), { status: 'cancelled', cancelReason: 'customer' }));
  await assertFails(updateDoc(doc(as.cust(), 'bookings', 'b3'), { status: 'cancelled' }));
});
test('customer cannot change fare or driver', async () => {
  await assertFails(updateDoc(doc(as.cust(), 'bookings', 'b1'), { fare: 1 }));
  await assertFails(updateDoc(doc(as.cust(), 'bookings', 'b1'), { driverPhone: DRV }));
});
test('customer cannot read another customer booking', async () => { await assertFails(getDoc(doc(as.other(), 'bookings', 'b2'))); });

// ---- drivers
const accept = (db, id, ph, slot = 'act') => { const b = writeBatch(db);
  b.update(doc(db, 'bookings', id), { status: 'assigned', driverPhone: ph, driverName: 'Test', assignedAt: serverTimestamp(), updatedAt: serverTimestamp() });
  if (slot) b.update(doc(db, 'drivers', ph), { [slot]: id, actAt: serverTimestamp() }); return b.commit(); };
test('driver accepts a searching ride (the ride goes into the driver\'s slot in the same write)', async () => {
  await assertSucceeds(accept(as.drv(), 'b1', DRV));
  assert.equal((await getDoc(doc(as.drv(), 'drivers', DRV))).data().act, 'b1');
});
test('one ride at a time: no accept without a slot; no second ride that has not started; one in progress + one next is fine', async () => {
  await assertFails(updateDoc(doc(as.drv(), 'bookings', 'b1'), { status: 'assigned', driverPhone: DRV, updatedAt: serverTimestamp() }), 'accept without the slot');
  await seed(async db => { await setDoc(doc(db, 'bookings', 'c1'), booking()); await setDoc(doc(db, 'bookings', 'c2'), booking()); await setDoc(doc(db, 'bookings', 'c3'), booking()); });
  await assertSucceeds(accept(as.drv(), 'c1', DRV));
  await assertFails(accept(as.drv(), 'c2', DRV, 'nxt'), 'second ride while the first has not started');
  await assertFails(accept(as.drv(), 'c2', DRV, 'act'), 'overwrite the slot of a ride not started');
  await assertSucceeds(updateDoc(doc(as.drv(), 'bookings', 'c1'), { status: 'ontrip', startedAt: serverTimestamp() }));
  await assertSucceeds(accept(as.drv(), 'c2', DRV, 'nxt'), 'next ride while on a trip');
  await assertFails(accept(as.drv(), 'c3', DRV, 'act'), 'a third ride');
  await assertSucceeds(updateDoc(doc(as.drv(), 'bookings', 'c1'), { status: 'done', doneAt: serverTimestamp() }));
  await assertFails(accept(as.drv(), 'c3', DRV, 'act'), 'next ride (not started) still holds');
  await assertSucceeds(updateDoc(doc(as.drv(), 'bookings', 'c2'), { status: 'ontrip', startedAt: serverTimestamp() }));
  await assertSucceeds(accept(as.drv(), 'c3', DRV, 'act'), 'finished slot is free again');
});
test('one ride at a time: a driver cannot point a slot at another driver\'s ride or a ride that is not theirs', async () => {
  await assertFails(updateDoc(doc(as.drv(), 'drivers', DRV), { act: 'b2x' }));
  await seed(db => setDoc(doc(db, 'bookings', 'o1'), booking({ status: 'assigned', driverPhone: '+919999900099' })));
  await assertFails(updateDoc(doc(as.drv(), 'drivers', DRV), { act: 'o1' }));
  await assertSucceeds(updateDoc(doc(as.drv(), 'drivers', DRV), { online: true }), 'other own fields still fine');
});
test('a pre-booking more than 45 minutes away needs no slot', async () => {
  await seed(db => setDoc(doc(db, 'bookings', 'f1'), booking({ when: Date.now() + 3 * 3600e3 })));
  await assertSucceeds(accept(as.drv(), 'f1', DRV, null));
});
test('blocked driver cannot accept', async () => {
  await assertFails(accept(as.drv2(), 'b1', DRV2));
});
test('driver who cancelled (exclude) cannot take it again', async () => {
  await seed(db => setDoc(doc(db, 'bookings', 'bx'), booking({ exclude: [DRV] })));
  await assertFails(accept(as.drv(), 'bx', DRV));
});
test('driver starts, finishes with final bill and commission', async () => {
  await assertSucceeds(updateDoc(doc(as.drv(), 'bookings', 'b2'), { status: 'ontrip', startedAt: serverTimestamp(), pinOk: true }));
  await assertSucceeds(updateDoc(doc(as.drv(), 'bookings', 'b3'), { status: 'done', fareFinal: 274, comm: 20, commLocal: true, fx: { trip: 204 }, doneAt: serverTimestamp() }));
});
test('driver cannot jump assigned → done, nor set an absurd bill or commission > bill', async () => {
  await assertFails(updateDoc(doc(as.drv(), 'bookings', 'b2'), { status: 'done' }));
  await assertFails(updateDoc(doc(as.drv(), 'bookings', 'b3'), { status: 'done', fareFinal: 999999 }));
  await assertFails(updateDoc(doc(as.drv(), 'bookings', 'b3'), { status: 'done', fareFinal: 200, comm: 500 }));
});
test('driver can rate the customer after done, nothing else', async () => {
  await assertSucceeds(updateDoc(doc(as.drv(), 'bookings', 'b4'), { custRating: 4 }));
  await assertFails(updateDoc(doc(as.drv(), 'bookings', 'b4'), { fareFinal: 10 }));
});
test('driver cannot touch another driver ride', async () => { await assertFails(updateDoc(doc(as.drv2(), 'bookings', 'b2'), { status: 'cancelled' })); });
test('driver wallet: may lower, never raise', async () => {
  await assertSucceeds(updateDoc(doc(as.drv(), 'drivers', DRV), { wallet: increment(-20) }));
  await assertFails(updateDoc(doc(as.drv(), 'drivers', DRV), { wallet: increment(50) }));
});
test('server commission mode: driver can no longer lower own wallet', async () => {
  await seed(db => setDoc(doc(db, 'config', 'app'), { comm: 10, serverComm: true }));
  await assertFails(updateDoc(doc(as.drv(), 'drivers', DRV), { wallet: 480 }));
  await assertSucceeds(updateDoc(doc(as.drv(), 'drivers', DRV), { online: true }));
});
test('driver signs the agreement on own record (server time), nothing else rides along', async () => {
  await assertSucceeds(updateDoc(doc(as.drv(), 'drivers', DRV), { consent: { v: '2026-11-03', name: 'Test', lang: 'ta', ua: 'x', at: serverTimestamp() }, updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(as.drv(), 'drivers', DRV), { consent: { v: '2026-11-03', name: 'Test', at: 12345 } }));          // back-dated
  await assertFails(updateDoc(doc(as.drv(), 'drivers', DRV), { consent: { v: '2026-11-03', name: 'Test', at: serverTimestamp(), ok: true } }));
  // phone setup report (dev): short values, server time, nothing else; never the wallet with it
  await assertSucceeds(updateDoc(doc(as.drv(), 'drivers', DRV), { dev: { app: '1.0.16+', ovl: true, pwr: false, loc: 'granted', notif: 'granted', os: 'Android 14', mk: 'realme', at: serverTimestamp() } }));
  await assertFails(updateDoc(doc(as.drv(), 'drivers', DRV), { dev: { app: '1.0.16+', ovl: true, at: 12345 } }));
  await assertFails(updateDoc(doc(as.drv(), 'drivers', DRV), { dev: { app: '1.0.16+', ovl: 'yes', at: serverTimestamp() } }));
  await assertFails(updateDoc(doc(as.drv(), 'drivers', DRV), { dev: { app: '1.0.16+', at: serverTimestamp(), blocked: false } }));
  await assertFails(updateDoc(doc(as.drv(), 'drivers', DRV), { dev: { app: 'x'.repeat(40), at: serverTimestamp() } }));
  await assertFails(updateDoc(doc(as.drv(), 'drivers', DRV), { dev: { app: '1.0.16+', at: serverTimestamp() }, wallet: 999999 }));
  await assertFails(updateDoc(doc(as.drv(), 'drivers', DRV), { consent: { v: '2026-11-03', name: 'T', at: serverTimestamp() }, blocked: false }));
  await assertFails(updateDoc(doc(as.drv2(), 'drivers', DRV), { consent: { v: '2026-11-03', name: 'X', at: serverTimestamp() } })); // someone else's record
});
test('blocked driver cannot go online', async () => { await assertFails(updateDoc(doc(as.drv2(), 'drivers', DRV2), { online: true })); });
test('driver live position: own doc, known fields only', async () => {
  await assertSucceeds(setDoc(doc(as.drv(), 'live', DRV), { lat: 12.9, lon: 79.1, gh: 'tf3k', online: true, busy: false, veh: 'sedan', updatedAt: serverTimestamp() }));
  await assertFails(setDoc(doc(as.drv(), 'live', DRV2), { lat: 12.9, lon: 79.1 }));
  await assertFails(setDoc(doc(as.drv(), 'live', DRV), { lat: 12.9, lon: 79.1, wallet: 9999 }));
});
test('live position is private: office, the driver and only the customer of the current ride', async () => {
  await seed(async db => {
    await setDoc(doc(db, 'live', DRV), { lat: 12.9, lon: 79.1, gh: 'tf3k', online: true, busy: true, bk: 'b2', veh: 'sedan' });
    await setDoc(doc(db, 'live', DRV2), { lat: 12.9, lon: 79.1, gh: 'tf3k', online: true, busy: false, bk: '', veh: 'sedan' });
    await setDoc(doc(db, 'live', '+919999900007'), { lat: 12.9, lon: 79.1, busy: true, bk: 'b2' }); // bk pointing at a ride of another driver
  });
  await assertSucceeds(getDoc(doc(as.staff(), 'live', DRV)));
  await assertSucceeds(getDoc(doc(as.drv(), 'live', DRV)));
  await assertSucceeds(getDoc(doc(as.cust(), 'live', DRV)));           // b2 is this customer's ride with DRV
  await assertFails(getDoc(doc(as.other(), 'live', DRV)));             // another customer
  await assertFails(getDoc(doc(as.google(), 'live', DRV)));
  await assertFails(getDoc(doc(as.cust(), 'live', DRV2)));             // not on a ride with this customer
  await assertFails(getDoc(doc(as.cust(), 'live', '+919999900007')));  // bk of someone else's ride
  await assertFails(getDoc(doc(as.drv2(), 'live', DRV)));              // other drivers
  await assertFails(getDocs(collection(as.cust(), 'live')));            // no listing of every driver
  await assertFails(getDocs(query(collection(as.cust(), 'live'), where('gh', '>=', 'tf3'), where('gh', '<', 'tf3~'))));
  await assertFails(getDoc(doc(as.anon(), 'live', DRV)));
  await assertSucceeds(getDocs(collection(as.staff(), 'live')));
});
test('driver writes bk (string, short) on live', async () => {
  await assertSucceeds(setDoc(doc(as.drv(), 'live', DRV), { lat: 12.9, lon: 79.1, gh: 'tf3k', online: true, busy: true, bk: 'b2', veh: 'sedan', updatedAt: serverTimestamp() }));
  await assertFails(setDoc(doc(as.drv(), 'live', DRV), { lat: 12.9, lon: 79.1, bk: 5 }));
  // heading / speed / accuracy (office map, rider's map): bounded numbers only
  await assertSucceeds(setDoc(doc(as.drv(), 'live', DRV), { lat: 12.9, lon: 79.1, gh: 'tf3k', online: true, busy: false, bk: '', veh: 'sedan', hd: 270, sp: 32.5, acc: 8, updatedAt: serverTimestamp() }));
  await assertSucceeds(setDoc(doc(as.drv(), 'live', DRV), { lat: 12.9, lon: 79.1, online: true, hd: -1, sp: 0, acc: 0 }));
  await assertFails(setDoc(doc(as.drv(), 'live', DRV), { lat: 12.9, lon: 79.1, hd: 400 }));
  await assertFails(setDoc(doc(as.drv(), 'live', DRV), { lat: 12.9, lon: 79.1, sp: -3 }));
  await assertFails(setDoc(doc(as.drv(), 'live', DRV), { lat: 12.9, lon: 79.1, acc: 'good' }));
  await assertFails(setDoc(doc(as.drv(), 'live', DRV), { lat: 12.9, lon: 79.1, sp: 900 }));
  await assertFails(setDoc(doc(as.drv(), 'live', DRV), { lat: 12.9, lon: 79.1, bk: 'x'.repeat(41) }));
});
test('nearby cars: any logged-in user reads; only the driver writes own login id, no phone/name', async () => {
  const car = { lat: 12.917, lon: 79.133, gh: 'tf3k', online: true, busy: false, veh: 'sedan', updatedAt: serverTimestamp() };
  await assertSucceeds(setDoc(doc(as.drv(), 'cars', 'u-drv'), car));
  await assertFails(setDoc(doc(as.drv(), 'cars', 'u-drv2'), car));                      // someone else's id
  await assertFails(setDoc(doc(as.cust(), 'cars', CUST), car));                         // customers cannot add cars
  await assertFails(setDoc(doc(as.drv(), 'cars', 'u-drv'), { ...car, phone: DRV }));    // no extra fields
  await assertFails(setDoc(doc(as.drv(), 'cars', 'u-drv'), { ...car, name: 'Ravi' }));
  await assertFails(setDoc(doc(as.drv(), 'cars', 'u-drv'), { ...car, lat: 200 }));
  await assertFails(setDoc(doc(as.drv(), 'cars', 'u-drv'), { ...car, online: 'yes' }));
  // "free soon" fields while a local trip is running
  await assertSucceeds(setDoc(doc(as.drv(), 'cars', 'u-drv'), { ...car, busy: true, fAt: Date.now() + 6e5, flat: 12.95, flon: 79.13, fgh: 'tf238tk' }));
  await assertFails(setDoc(doc(as.drv(), 'cars', 'u-drv'), { ...car, fAt: 'soon' }));
  await assertFails(setDoc(doc(as.drv(), 'cars', 'u-drv'), { ...car, fAt: 1, flat: 500, flon: 79.13, fgh: 'x' }));
  await assertFails(setDoc(doc(as.drv(), 'cars', 'u-drv'), { ...car, fAt: 1, flat: 12.95, flon: 79.13, fgh: 'x'.repeat(13) }));
  await assertFails(setDoc(doc(as.drv(), 'cars', 'u-drv'), { ...car, fAt: 1, dropAddr: 'CMC' }));
  await assertSucceeds(setDoc(doc(as.drv(), 'cars', 'u-drv'), car));
  await assertSucceeds(getDocs(query(collection(as.anon(), 'cars'), where('fgh', '>=', 'tf2'), where('fgh', '<', 'tf2~'))));
  await assertSucceeds(getDocs(query(collection(as.cust(), 'cars'), where('gh', '>=', 'tf3'), where('gh', '<', 'tf3~'))));
  await assertSucceeds(getDocs(collection(as.google(), 'cars')));
  await assertSucceeds(getDocs(collection(as.anon(), 'cars')));                         // visitors see the vehicles around (no phone / name in cars)
  await assertSucceeds(setDoc(doc(as.drv(), 'cars', 'u-drv'), { ...car, on: true }));    // the driver's own ON switch
  await assertFails(setDoc(doc(as.drv(), 'cars', 'u-drv'), { ...car, on: 'yes' }));
  await assertFails(setDoc(doc(as.anon(), 'cars', 'u-x'), { ...car, on: true }));
  await assertFails(deleteDoc(doc(as.drv2(), 'cars', 'u-drv')));
  await assertSucceeds(deleteDoc(doc(as.drv(), 'cars', 'u-drv')));
});
test('driver cannot read the PIN', async () => {
  await seed(db => setDoc(doc(db, 'bookings', 'b2', 'private', 'pin'), { pin: '1234' }));
  await assertFails(getDoc(doc(as.drv(), 'bookings', 'b2', 'private', 'pin')));
  await assertSucceeds(getDoc(doc(as.cust(), 'bookings', 'b2', 'private', 'pin')));
});

// ---- office
test('customer phone: hidden from drivers until they accept; only the accepting driver reads it', async () => {
  await seed(async db => {
    await setDoc(doc(db, 'bookings', 'b1', 'private', 'contact'), { custPhone: CPH, riderPhone: null });
    await setDoc(doc(db, 'bookings', 'b2', 'private', 'contact'), { custPhone: CPH, riderPhone: '9876543210' });
  });
  await assertFails(getDoc(doc(as.drv(), 'bookings', 'b1', 'private', 'contact')));   // waiting ride: nobody sees it
  await assertSucceeds(getDoc(doc(as.drv(), 'bookings', 'b2', 'private', 'contact'))); // my accepted ride
  await assertFails(getDoc(doc(as.drv2(), 'bookings', 'b2', 'private', 'contact')));  // another driver
  await assertFails(getDoc(doc(as.drv(), 'bookings', 'b2', 'private', 'pin')));       // the PIN stays hidden
  await assertFails(setDoc(doc(as.drv(), 'bookings', 'b2', 'private', 'contact'), { custPhone: '+910' }));
  await assertSucceeds(getDoc(doc(as.cust(), 'bookings', 'b2', 'private', 'contact')));
  await assertSucceeds(setDoc(doc(as.cust(), 'bookings', 'b1', 'private', 'contact'), { custPhone: CPH }));
  await assertSucceeds(getDoc(doc(as.staff(), 'bookings', 'b1', 'private', 'contact')));
  await assertFails(getDoc(doc(as.other(), 'bookings', 'b1', 'private', 'contact')));
});
test('server PIN mode: the driver cannot start an app ride; customer can; phone bookings still can', async () => {
  await assertSucceeds(updateDoc(doc(as.drv(), 'bookings', 'b2'), { status: 'ontrip', pinOk: true }));   // switch off: as before
  await seed(async db => { await setDoc(doc(db, 'config', 'app'), { comm: 10, serverPin: true });
    await setDoc(doc(db, 'bookings', 'b2'), booking({ status: 'assigned', driverPhone: DRV }));
    await setDoc(doc(db, 'bookings', 'b5'), booking({ status: 'assigned', driverPhone: DRV }));
    await setDoc(doc(db, 'bookings', 'p9'), booking({ customerUid: null, src: 'phone', status: 'assigned', driverPhone: DRV })); });
  await assertFails(updateDoc(doc(as.drv(), 'bookings', 'b2'), { status: 'ontrip', pinOk: true }));
  await assertSucceeds(updateDoc(doc(as.drv(), 'bookings', 'b2'), { status: 'arrived', arrivedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(doc(as.drv(), 'bookings', 'p9'), { status: 'ontrip' }));
  await assertSucceeds(updateDoc(doc(as.cust(), 'bookings', 'b5'), { status: 'ontrip' }));
  await assertSucceeds(updateDoc(doc(as.drv(), 'bookings', 'b3'), { status: 'done', fareFinal: 200, comm: 20 }));  // a running trip still ends
});
test('staff can assign and edit bookings but not change a wallet', async () => {
  await assertSucceeds(updateDoc(doc(as.staff(), 'bookings', 'b1'), { status: 'assigned', driverPhone: DRV }));
  await assertFails(updateDoc(doc(as.staff(), 'drivers', DRV), { wallet: 9999 }));
  await assertSucceeds(updateDoc(doc(as.staff(), 'drivers', DRV), { notes: ['ok'] }));
});
test('recharge approval is server-only (walletOp); the owner may only reject a pending request, once', async () => {
  await assertFails(updateDoc(doc(as.owner(), 'recharges', 'r1'), { status: 'approved' }));
  await assertFails(updateDoc(doc(as.owner(), 'recharges', 'r1'), { status: 'rejected', amt: 1 }), 'nothing else changes');
  await assertSucceeds(updateDoc(doc(as.owner(), 'recharges', 'r1'), { status: 'rejected', approvedAt: serverTimestamp(), approvedBy: '+918220201462' }));
  await assertFails(updateDoc(doc(as.owner(), 'recharges', 'r1'), { status: 'rejected' }), 'only a pending one');
});
test('recharge request: id u_<UTR>, the same UTR only once, screenshot with it; UTR locks server-only', async () => {
  const R = (utr, x = {}) => ({ driverPhone: DRV, driverName: 'Test', amt: 500, utr, status: 'pending', date: 1, createdAt: serverTimestamp(), ...x });
  await assertSucceeds(setDoc(doc(as.drv(), 'recharges', 'u_401234567890'), R('401234567890')));
  await assertFails(setDoc(doc(as.drv(), 'recharges', 'u_401234567890'), R('401234567890')), 'the same UTR twice');
  await assertFails(setDoc(doc(as.drv2(), 'recharges', 'u_401234567890'), { ...R('401234567890'), driverPhone: DRV2 }), 'another driver, same UTR');
  await assertFails(setDoc(doc(as.drv(), 'recharges', 'u_401234567891'), R('401234567892')), 'id and UTR must match');
  await assertFails(setDoc(doc(as.drv(), 'recharges', 'x401234567893'), R('401234567893')), 'id must be u_<UTR>');
  await assertFails(addDoc(collection(as.drv(), 'recharges'), R('401234567894')), 'random ids are no longer allowed');
  await assertFails(setDoc(doc(as.drv(), 'recharges', 'u_401234567895'), R('401234567895', { status: 'approved' })));
  await assertFails(setDoc(doc(as.drv(), 'recharges', 'u_401234567896'), R('401234567896', { amt: 500.5 })), 'whole rupees');
  await assertFails(setDoc(doc(as.drv(), 'recharges', 'u_401234567897'), R('401234567897', { wallet: 1 })), 'no extra fields');
  await assertFails(setDoc(doc(as.drv(), 'recharges', 'u_401234567898'), { ...R('401234567898'), driverPhone: DRV2 }), 'not for another driver');
  // screenshot: only in the same write as the request
  const img = 'data:image/jpeg;base64,' + 'A'.repeat(1000);
  const dv = as.drv(); const b = writeBatch(dv); b.set(doc(dv, 'recharges', 'u_501234567890'), R('501234567890', { proof: true })); b.set(doc(dv, 'recharges', 'u_501234567890', 'proof', 'img'), { img, at: serverTimestamp() });
  await assertSucceeds(b.commit());
  await assertSucceeds(getDoc(doc(as.drv(), 'recharges', 'u_501234567890', 'proof', 'img')));
  await assertSucceeds(getDoc(doc(as.owner(), 'recharges', 'u_501234567890', 'proof', 'img')));
  await assertFails(getDoc(doc(as.drv2(), 'recharges', 'u_501234567890', 'proof', 'img')));
  await assertFails(setDoc(doc(as.drv(), 'recharges', 'u_401234567890', 'proof', 'img'), { img, at: serverTimestamp() }), 'no screenshot added later');
  const b2 = writeBatch(dv); b2.set(doc(dv, 'recharges', 'u_601234567890'), R('601234567890')); b2.set(doc(dv, 'recharges', 'u_601234567890', 'proof', 'img'), { img: 'data:image/png;base64,AAAA', at: serverTimestamp() });
  await assertFails(b2.commit(), 'JPEG only');
  const b3 = writeBatch(dv); b3.set(doc(dv, 'recharges', 'u_701234567890'), R('701234567890')); b3.set(doc(dv, 'recharges', 'u_701234567890', 'proof', 'img'), { img: 'data:image/jpeg;base64,' + 'A'.repeat(460000), at: serverTimestamp() });
  await assertFails(b3.commit(), 'too big');
  for (const who of ['owner', 'staff', 'drv']) await assertFails(setDoc(doc(as[who](), 'utrs', '401234567890'), { rechargeId: 'x' }), who + ' cannot write a UTR lock');
  await assertSucceeds(getDoc(doc(as.owner(), 'utrs', '401234567890')));
  await assertFails(getDoc(doc(as.drv(), 'utrs', '401234567890')));
});
test('staff cannot approve recharges or edit config', async () => {
  await assertFails(updateDoc(doc(as.staff(), 'recharges', 'r1'), { status: 'approved' }));
  await assertFails(setDoc(doc(as.staff(), 'config', 'app'), { comm: 1 }, { merge: true }));
});
test('blocked list is private', async () => {
  await assertSucceeds(setDoc(doc(as.owner(), 'blocked', '+919111111111'), { by: OWNER }));
  await assertFails(getDoc(doc(as.cust(), 'blocked', '+919111111111')));
});
test('ledger is server-only', async () => {
  await assertFails(setDoc(doc(as.owner(), 'ledger', 'x'), { amt: 1 }));
  await assertFails(setDoc(doc(as.drv(), 'ledger', 'x'), { amt: 1 }));
});
test('error reports: small, write-only for the public', async () => {
  await assertSucceeds(addDoc(collection(as.anon(), 'errors'), { app: 'c', msg: 'boom', at: 1 }));
  await assertFails(addDoc(collection(as.anon(), 'errors'), { app: 'c', msg: 'x'.repeat(2000) }));
  await assertFails(getDoc(doc(as.cust(), 'errors', 'x')));
});
test('booking funnel rows: anonymous, fixed shape, staff-only read', async () => {
  const ok = { app: 'customer', v: '116', step: 'open', sid: 'abc123xyz', src: 'facebook', at: Date.now() };
  await assertSucceeds(addDoc(collection(as.anon(), 'events'), ok));
  await assertSucceeds(addDoc(collection(as.cust(), 'events'), { ...ok, step: 'booked' }));
  await assertFails(addDoc(collection(as.anon(), 'events'), { ...ok, step: 'hacked' }));
  // v163: login steps need the browser kind (fixed list) and the server's own time; a short reason is allowed
  const lg = { ...ok, br: 'fb', ts: serverTimestamp() };
  await assertSucceeds(addDoc(collection(as.anon(), 'events'), { ...lg, step: 'otp_requested' }));
  await assertSucceeds(addDoc(collection(as.anon(), 'events'), { ...lg, step: 'login_failed', br: 'chrome', why: 'send:auth/internal-error' }));
  await assertSucceeds(addDoc(collection(as.anon(), 'events'), { ...lg, step: 'login_success', br: 'ig' }));
  await assertSucceeds(addDoc(collection(as.anon(), 'events'), { ...lg, step: 'home' }));                       // old steps may carry them too
  await assertFails(addDoc(collection(as.anon(), 'events'), { ...ok, step: 'otp_sent', br: 'fb' }));               // no server time
  await assertFails(addDoc(collection(as.anon(), 'events'), { ...ok, step: 'otp_sent', ts: serverTimestamp() }));  // no browser kind
  await assertFails(addDoc(collection(as.anon(), 'events'), { ...lg, step: 'otp_sent', ts: new Date(Date.now() - 3600e3) }));   // made-up time
  await assertFails(addDoc(collection(as.anon(), 'events'), { ...lg, step: 'otp_sent', br: 'netscape' }));         // browser not on the list
  await assertFails(addDoc(collection(as.anon(), 'events'), { ...lg, step: 'login_failed', why: 'y'.repeat(61) }));
  await assertFails(addDoc(collection(as.anon(), 'events'), { ...lg, step: 'login_failed', why: 5 }));
  await assertFails(addDoc(collection(as.anon(), 'events'), { ...lg, step: 'login_failed', why: 'send:9876543210' }));   // a mobile number
  await assertFails(addDoc(collection(as.anon(), 'events'), { ...ok, src: '9876543210' }));
  // sid is a random visit id: no number pattern check on it (a random id can, rarely, hold 10 digits in a row) — length limits only
  await assertSucceeds(addDoc(collection(as.anon(), 'events'), { ...ok, sid: 'ab9876543210' }));
  await assertFails(addDoc(collection(as.anon(), 'events'), { ...lg, step: 'otp_sent', ua: 'Mozilla' }));          // unknown field
  await assertFails(addDoc(collection(as.anon(), 'events'), { ...ok, phone: '9999900001' }));
  await assertFails(addDoc(collection(as.anon(), 'events'), { ...ok, app: 'driver' }));
  await assertFails(addDoc(collection(as.anon(), 'events'), { ...ok, sid: 'x'.repeat(40) }));
  await assertFails(addDoc(collection(as.anon(), 'events'), { ...ok, src: 'y'.repeat(30) }));
  await assertFails(addDoc(collection(as.anon(), 'events'), { ...ok, at: 'now' }));
  await assertFails(getDocs(collection(as.cust(), 'events')));
  await assertFails(getDocs(collection(as.anon(), 'events')));
  await assertSucceeds(getDocs(collection(as.staff(), 'events')));
  // clients can only add: no update, no delete (v163 check)
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'events/e1'), ok));
  await assertFails(updateDoc(doc(as.cust(), 'events/e1'), { step: 'done' }));
  await assertFails(deleteDoc(doc(as.cust(), 'events/e1')));
  await assertFails(deleteDoc(doc(as.anon(), 'events/e1')));
});
test('signed-out users read nothing', async () => {
  await assertFails(getDoc(doc(as.anon(), 'config', 'app')));
  await assertFails(getDoc(doc(as.anon(), 'bookings', 'b1')));
});

// ---- attack attempts (security audit 4 Nov): privilege escalation and reading other people's data
test('attack: nobody can make themselves office staff or owner', async () => {
  await assertFails(setDoc(doc(as.cust(), 'staff', CPH), { role: 'owner' }));
  await assertFails(setDoc(doc(as.drv(), 'staff', DRV), { role: 'staff' }));
  await assertFails(updateDoc(doc(as.staff(), 'staff', STAFF), { role: 'owner' }));
  await assertFails(setDoc(doc(as.google(), 'staff', '+919000000077'), { role: 'owner' }));
});
test('attack: a customer cannot register as a driver or approve their own application', async () => {
  await assertFails(setDoc(doc(as.cust(), 'drivers', CPH), { name: 'Me', veh: 'sedan', wallet: 99999 }));
  await assertSucceeds(setDoc(doc(as.cust(), 'driverApps', CPH), { status: 'pending', name: 'Me' }));
  await assertFails(updateDoc(doc(as.cust(), 'driverApps', CPH), { status: 'approved' }));
  await assertFails(setDoc(doc(as.other(), 'driverApps', CPH), { status: 'pending' }), 'cannot write another number\'s application');
});
test('attack: customers cannot change prices / settings or read other customers', async () => {
  await assertFails(setDoc(doc(as.cust(), 'config', 'app'), { comm: 0 }, { merge: true }));
  await assertFails(setDoc(doc(as.drv(), 'config', 'app'), { comm: 0 }, { merge: true }));
  await seed(async db => setDoc(doc(db, 'users', 'u-other'), { name: 'Other', phone: '+919888888888' }));
  await assertFails(getDoc(doc(as.cust(), 'users', 'u-other')));
  await assertFails(setDoc(doc(as.cust(), 'users', 'u-other'), { name: 'hacked' }));
});
test('attack: a driver cannot read another driver record or someone else\'s recharge', async () => {
  await assertFails(getDoc(doc(as.drv2(), 'recharges', 'r1')));
  await assertFails(updateDoc(doc(as.drv(), 'recharges', 'r1'), { status: 'approved' }));
  await assertFails(updateDoc(doc(as.drv(), 'drivers', DRV2), { online: true }));
});
test('attack: server-only records (removal backups, deletion audit, limits) are closed to every app user, even the owner', async () => {
  for (const who of ['owner', 'staff', 'drv', 'cust']) {
    await assertFails(getDoc(doc(as[who](), 'purgeBackups', 'x')), who);
    await assertFails(setDoc(doc(as[who](), 'purgeBackups', 'x'), { a: 1 }), who);
    await assertFails(setDoc(doc(as[who](), 'deletions', 'x'), { a: 1 }), who);
    await assertFails(setDoc(doc(as[who](), 'deletionRequests', '+919111111111'), { status: 'done' }), who);
  }
});
test('attack: chats of a ride are closed to other customers and other drivers', async () => {
  await seed(async db => setDoc(doc(db, 'bookings', 'b2', 'chat', 'm1'), { from: 'c', text: 'hi' }));
  await assertFails(getDoc(doc(as.other(), 'bookings', 'b2', 'chat', 'm1')));
  await assertFails(getDoc(doc(as.drv2(), 'bookings', 'b2', 'chat', 'm1')));
  await assertFails(addDoc(collection(as.other(), 'bookings', 'b2', 'chat'), { from: 'c', text: 'spam' }));
});
test('attack: an applicant can upload only the join-form document slots, each under 1 MB', async () => {
  await assertSucceeds(setDoc(doc(as.cust(), 'driverApps', CPH, 'files', 'dlF'), { data: 'data:image/jpeg;base64,xx' }));
  await assertFails(setDoc(doc(as.cust(), 'driverApps', CPH, 'files', 'junk1'), { data: 'x' }));
  await assertFails(setDoc(doc(as.cust(), 'driverApps', CPH, 'files', 'photo'), { data: 'x'.repeat(1000001) }));
  await assertFails(setDoc(doc(as.other(), 'driverApps', CPH, 'files', 'photo'), { data: 'x' }));
});

// ---- WhatsApp settings / log / replies
test('WhatsApp settings: owner writes, staff reads, drivers and customers cannot read the test numbers', async () => {
  await assertSucceeds(setDoc(doc(as.owner(), 'waConfig', 'main'), { on: false, phoneId: '1234567890', testTo: ['9944640416'], kinds: ['done'], updatedAt: serverTimestamp() }));
  await assertSucceeds(getDoc(doc(as.staff(), 'waConfig', 'main')));
  await assertFails(setDoc(doc(as.staff(), 'waConfig', 'main'), { on: true }));
  await assertFails(getDoc(doc(as.drv(), 'waConfig', 'main')));
  await assertFails(getDoc(doc(as.cust(), 'waConfig', 'main')));
  await assertFails(getDoc(doc(as.anon(), 'waConfig', 'main')));
  await assertFails(setDoc(doc(as.owner(), 'waConfig', 'main'), { on: 'yes' }), 'on must be true/false');
  await assertFails(setDoc(doc(as.owner(), 'waConfig', 'main'), { on: true, token: 'EAAG…' }), 'no tokens in the database');
  await assertFails(setDoc(doc(as.owner(), 'waConfig', 'main'), { on: true, phoneId: 'abc' }));
  await assertFails(setDoc(doc(as.owner(), 'waConfig', 'other'), { on: true }));
  await assertFails(setDoc(doc(as.owner(), 'waConfig', 'main'), { on: true, testTo: ['1', '2', '3', '4', '5', '6'] }));
});
test('WhatsApp log and replies: server writes, office reads, office only marks replies seen', async () => {
  await seed(async db => {
    await setDoc(doc(db, 'waLog', 'b1_done'), { bookingId: 'b1', to: '919999900001', status: 'read' });
    await setDoc(doc(db, 'waInbox', 'm1'), { from: '919999900001', text: 'hi', seen: false });
  });
  await assertSucceeds(getDoc(doc(as.staff(), 'waLog', 'b1_done')));
  await assertFails(getDoc(doc(as.drv(), 'waLog', 'b1_done')));
  await assertFails(getDoc(doc(as.cust(), 'waLog', 'b1_done')));
  await assertFails(setDoc(doc(as.owner(), 'waLog', 'x'), { status: 'read' }));
  await assertFails(updateDoc(doc(as.owner(), 'waLog', 'b1_done'), { status: 'failed' }));
  await assertSucceeds(getDoc(doc(as.staff(), 'waInbox', 'm1')));
  await assertFails(getDoc(doc(as.cust(), 'waInbox', 'm1')));
  await assertSucceeds(updateDoc(doc(as.staff(), 'waInbox', 'm1'), { seen: true }));
  await assertFails(updateDoc(doc(as.staff(), 'waInbox', 'm1'), { text: 'changed' }));
  await assertFails(setDoc(doc(as.owner(), 'waInbox', 'm2'), { from: '1', text: 'fake' }));
  await assertFails(getDoc(doc(as.owner(), 'waMsgs', 'k')));
});

// ---- public website data + contact form
test('website data: everyone reads, only the owner writes known fields', async () => {
  await assertSucceeds(setDoc(doc(as.owner(), 'public', 'site'), { phone: '7200730416', places: [{ id: 'fort', ta: 'கோட்டை', en: 'Fort' }], updatedAt: serverTimestamp() }));
  await assertSucceeds(setDoc(doc(as.owner(), 'public', 'prices'), { fares: { mini: { base: 105, per: 16 } }, out: {}, updatedAt: serverTimestamp() }));
  await assertSucceeds(getDoc(doc(as.anon(), 'public', 'site')));
  await assertSucceeds(getDoc(doc(as.anon(), 'public', 'prices')));
  await assertFails(setDoc(doc(as.staff(), 'public', 'site'), { phone: '9' }));
  await assertFails(setDoc(doc(as.anon(), 'public', 'prices'), { fares: {} }));
  await assertFails(setDoc(doc(as.cust(), 'public', 'site'), { phone: '9' }));
  await assertFails(setDoc(doc(as.owner(), 'public', 'site'), { phone: '1', blocked: ['9999900001'] }), 'unknown field');
  await assertFails(setDoc(doc(as.owner(), 'public', 'prices'), { fares: {}, comm: 10 }), 'commission is not public');
  // station fixed fares are public (guests see the same price); at most 40 rows, a list only
  await assertSucceeds(setDoc(doc(as.owner(), 'public', 'prices'), { fares: {}, stf: [{ veh: 'auto', fare: 120, both: true, a: { k: 'katpadi', lat: 12.97, lon: 79.13 }, b: { k: 'cmc', lat: 12.92, lon: 79.13 } }], updatedAt: serverTimestamp() }));
  await assertFails(setDoc(doc(as.owner(), 'public', 'prices'), { fares: {}, stf: 'x' }), 'stf must be a list');
  await assertFails(setDoc(doc(as.owner(), 'public', 'prices'), { fares: {}, stf: Array.from({ length: 41 }, () => ({ veh: 'auto', fare: 1 })) }), 'at most 40 station fares');
  await assertFails(setDoc(doc(as.staff(), 'public', 'prices'), { fares: {}, stf: [] }), 'staff cannot change public prices');
  await assertFails(setDoc(doc(as.owner(), 'public', 'other'), { x: 1 }));
  await assertFails(setDoc(doc(as.owner(), 'public', 'site'), { places: Array.from({ length: 25 }, (_, i) => ({ id: 'p' + i })) }));
});
test('website photos: everyone reads, owner uploads JPEG data only', async () => {
  const jpg = 'data:image/jpeg;base64,' + 'A'.repeat(1000);
  await assertSucceeds(setDoc(doc(as.owner(), 'siteImg', 'fort'), { data: jpg, at: serverTimestamp() }));
  await assertSucceeds(getDoc(doc(as.anon(), 'siteImg', 'fort')));
  await assertFails(setDoc(doc(as.staff(), 'siteImg', 'x'), { data: jpg }));
  await assertFails(setDoc(doc(as.owner(), 'siteImg', 'x'), { data: 'data:text/html;base64,PHNjcmlwdD4=' }), 'not an image');
  await assertFails(setDoc(doc(as.owner(), 'siteImg', 'x'), { data: 'javascript:alert(1)' }));
  await assertFails(setDoc(doc(as.owner(), 'siteImg', 'x'), { data: jpg, extra: 1 }));
  await assertSucceeds(deleteDoc(doc(as.owner(), 'siteImg', 'fort')));
});
test('contact form: anyone sends a checked enquiry; only the office reads and handles it', async () => {
  const e = o => ({ name: 'Priya', phone: '9944640416', kind: 'outstation', msg: 'Tirupati 2 days', status: 'open', src: 'web', createdAt: serverTimestamp(), ...o });
  await assertSucceeds(addDoc(collection(as.anon(), 'enquiries'), e()));
  await assertSucceeds(addDoc(collection(as.cust(), 'enquiries'), e({ msg: '' })));
  await assertFails(addDoc(collection(as.anon(), 'enquiries'), e({ phone: '12345' })));
  await assertFails(addDoc(collection(as.anon(), 'enquiries'), e({ name: 'x' })));
  await assertFails(addDoc(collection(as.anon(), 'enquiries'), e({ msg: 'x'.repeat(501) })));
  await assertFails(addDoc(collection(as.anon(), 'enquiries'), e({ kind: 'hack' })));
  await assertFails(addDoc(collection(as.anon(), 'enquiries'), e({ status: 'closed' })));
  await assertFails(addDoc(collection(as.anon(), 'enquiries'), e({ createdAt: new Date(2020, 1, 1) })));
  await assertFails(addDoc(collection(as.anon(), 'enquiries'), e({ note: 'x' })));
  await seed(async db => { await setDoc(doc(db, 'enquiries', 'q1'), e({ createdAt: new Date() })); });
  await assertFails(getDoc(doc(as.anon(), 'enquiries', 'q1')));
  await assertFails(getDoc(doc(as.cust(), 'enquiries', 'q1')));
  await assertFails(getDoc(doc(as.drv(), 'enquiries', 'q1')));
  await assertSucceeds(getDoc(doc(as.staff(), 'enquiries', 'q1')));
  await assertSucceeds(updateDoc(doc(as.staff(), 'enquiries', 'q1'), { status: 'progress', note: 'called', handledBy: STAFF, updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(as.staff(), 'enquiries', 'q1'), { phone: '9000000000' }));
  await assertFails(updateDoc(doc(as.staff(), 'enquiries', 'q1'), { status: 'spam' }));
  await assertFails(deleteDoc(doc(as.staff(), 'enquiries', 'q1')));
  await assertSucceeds(deleteDoc(doc(as.owner(), 'enquiries', 'q1')));
});

// ---- office staff: duty hours, turned off, what staff may change, requests to the owner, activity log
const ist = () => { const d = new Date(Date.now() + 330 * 60e3); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const shiftNow = () => ({ from: (ist() + 1440 - 60) % 1440, to: (ist() + 60) % 1440 });       // started an hour ago, ends in an hour
const shiftAway = () => ({ from: (ist() + 120) % 1440, to: (ist() + 240) % 1440 });           // starts in two hours
test('staff on duty reads; off duty or turned off reads nothing; owner any time', async () => {
  await seed(db => setDoc(doc(db, 'staff', STAFF), { role: 'staff', shift: shiftNow() }));
  await assertSucceeds(getDoc(doc(as.staff(), 'bookings', 'b1')));
  await seed(db => setDoc(doc(db, 'staff', STAFF), { role: 'staff', shift: shiftAway() }));
  await assertFails(getDoc(doc(as.staff(), 'bookings', 'b1')));
  await assertFails(updateDoc(doc(as.staff(), 'bookings', 'b1'), { status: 'cancelled', cancelReason: 'x' }));
  await assertSucceeds(getDoc(doc(as.staff(), 'staff', STAFF)), 'can still read their own login record (to show the duty hours)');
  await seed(db => setDoc(doc(db, 'staff', STAFF), { role: 'staff', shift: shiftNow(), active: false }));
  await assertFails(getDoc(doc(as.staff(), 'bookings', 'b1')));
  await seed(db => setDoc(doc(db, 'staff', OWNER), { role: 'owner', shift: shiftAway(), active: false }));
  await assertSucceeds(getDoc(doc(as.owner(), 'bookings', 'b1')));
});
test('staff dispatch only: assign, start, cancel yes — fare, bill, commission, payment, done no', async () => {
  await assertSucceeds(updateDoc(doc(as.staff(), 'bookings', 'b1'), { status: 'assigned', driverPhone: DRV, driverName: 'Test', plate: 'TN23', assignedAt: serverTimestamp(), updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(doc(as.staff(), 'bookings', 'b2'), { status: 'ontrip', startedAt: serverTimestamp(), startedBy: 'office:' + STAFF }));
  await assertSucceeds(updateDoc(doc(as.staff(), 'bookings', 'b1'), { 'dispatch.review': false }));
  for (const bad of [{ fare: 999 }, { fareFinal: 999 }, { comm: 0 }, { billOk: { by: STAFF } }, { pay: 'upi' }, { tip: 50 }, { status: 'done' }, { customerUid: 'x' }])
    await assertFails(updateDoc(doc(as.staff(), 'bookings', 'b4'.replace('4', bad.status ? '3' : '1')), bad), JSON.stringify(bad));
  await assertSucceeds(updateDoc(doc(as.owner(), 'bookings', 'b1'), { fare: 250 }));
  await assertSucceeds(updateDoc(doc(as.owner(), 'bookings', 'b4'), { fareFinal: 300, billEdit: { by: OWNER } }));
  await assertFails(addDoc(collection(as.staff(), 'bookings'), booking({ customerUid: null, src: 'phone', fareFinal: 10 })));
  await assertSucceeds(addDoc(collection(as.staff(), 'bookings'), booking({ customerUid: null, src: 'phone' })));
});
test('staff cannot block a driver or touch a wallet; owner can', async () => {
  await assertFails(updateDoc(doc(as.staff(), 'drivers', DRV), { blocked: true }));
  await assertFails(updateDoc(doc(as.staff(), 'drivers', DRV), { wallet: 1 }));
  await assertSucceeds(updateDoc(doc(as.owner(), 'drivers', DRV), { blocked: true, wallet: 1 }));
});
test('requests to the owner: staff asks for themselves only; only the owner decides', async () => {
  const R = { kind: 'fare', by: STAFF, byName: 'Kavya', bk: 'b1', bkId: 'AB', cur: 190, want: 250, why: '12 km extra', status: 'pending', createdAt: serverTimestamp() };
  await assertSucceeds(setDoc(doc(as.staff(), 'staffReq', 'q1'), R));
  await assertFails(setDoc(doc(as.staff(), 'staffReq', 'q2'), { ...R, by: OWNER }));
  await assertFails(setDoc(doc(as.staff(), 'staffReq', 'q3'), { ...R, status: 'approved' }));
  await assertFails(setDoc(doc(as.staff(), 'staffReq', 'q4'), { ...R, why: '' }));
  await assertFails(setDoc(doc(as.drv(), 'staffReq', 'q5'), { ...R, by: DRV }));
  await assertFails(updateDoc(doc(as.staff(), 'staffReq', 'q1'), { status: 'approved', decidedBy: STAFF, decidedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(doc(as.owner(), 'staffReq', 'q1'), { status: 'approved', decidedBy: OWNER, decidedAt: serverTimestamp(), note: '' }));
  await assertFails(updateDoc(doc(as.owner(), 'staffReq', 'q1'), { status: 'rejected', decidedBy: OWNER }), 'decided once');
});
test('activity log: staff write their own entries, only the owner reads, nobody edits', async () => {
  await assertSucceeds(setDoc(doc(as.staff(), 'audit', 'a1'), { by: STAFF, byName: 'Kavya', act: 'assign', ref: 'AB', txt: 'Test', at: serverTimestamp() }));
  await assertFails(setDoc(doc(as.staff(), 'audit', 'a2'), { by: OWNER, act: 'assign', txt: '', at: serverTimestamp() }));
  await assertFails(getDoc(doc(as.staff(), 'audit', 'a1')));
  await assertSucceeds(getDoc(doc(as.owner(), 'audit', 'a1')));
  await assertFails(updateDoc(doc(as.owner(), 'audit', 'a1'), { txt: 'x' }));
  await assertFails(deleteDoc(doc(as.owner(), 'audit', 'a1')));
});
test('staff personal details and files: owner only; owner cannot demote or delete themselves', async () => {
  await assertSucceeds(setDoc(doc(as.owner(), 'staff', STAFF, 'private', 'profile'), { address: 'x' }));
  await assertFails(getDoc(doc(as.staff(), 'staff', STAFF, 'private', 'profile')));
  await assertSucceeds(setDoc(doc(as.owner(), 'staff', STAFF), { role: 'staff', shift: { from: 540, to: 1080 }, active: true }));
  await assertFails(setDoc(doc(as.owner(), 'staff', STAFF), { role: 'staff', shift: { from: 540, to: 540 } }));
  await assertFails(setDoc(doc(as.owner(), 'staff', OWNER), { role: 'staff' }));
  await assertFails(deleteDoc(doc(as.owner(), 'staff', OWNER)));
  await assertSucceeds(deleteDoc(doc(as.owner(), 'staff', STAFF)));
});
test('app feedback: customer and driver send a feedback ticket as themselves; only staff read it', async () => {
  const fb = (uid, o) => ({ uid, type: 'feedback', title: { ta: 'Feedback: App · ★★★★', en: 'Feedback: App · ★★★★' }, phone: '9999900001', cust: 'Priya', trip: '', note: 'nice', lat: null, lon: null, status: 'open', date: Date.now(), createdAt: serverTimestamp(), ...o });
  const r = await assertSucceeds(addDoc(collection(as.cust(), 'tickets'), fb(CUST)));
  await assertSucceeds(addDoc(collection(as.drv(), 'tickets'), fb('u-drv', { cust: 'Driver · Test', phone: '9999900002' })));
  await assertFails(addDoc(collection(as.cust(), 'tickets'), fb('u-drv')), 'not as someone else');
  await assertFails(addDoc(collection(as.anon(), 'tickets'), fb(CUST)), 'needs sign-in');
  await assertFails(addDoc(collection(as.cust(), 'tickets'), fb(CUST, { note: 'x'.repeat(1001) })), 'note too long');
  await assertSucceeds(getDoc(doc(as.cust(), 'tickets', r.id)));
  await assertFails(getDoc(doc(as.other(), 'tickets', r.id)));
  await assertSucceeds(getDoc(doc(as.staff(), 'tickets', r.id)));
  await assertSucceeds(updateDoc(doc(as.staff(), 'tickets', r.id), { status: 'closed' }));
  await assertFails(updateDoc(doc(as.cust(), 'tickets', r.id), { status: 'closed' }));
});
test('office files a driver\'s documents: only the owner, only known slots, only as an approved office record', async () => {
  const PH = '+919777700001';
  const rec = o => ({ name: 'Mani', phone: PH, veh: 'auto', plate: 'TN23A1', files: ['dlF'], status: 'approved', src: 'office', ...o });
  await assertFails(setDoc(doc(as.staff(), 'driverApps', PH), rec()), 'staff cannot create it');
  await assertFails(setDoc(doc(as.other(), 'driverApps', PH), rec()), 'strangers cannot');
  await assertFails(setDoc(doc(as.owner(), 'driverApps', PH), rec({ status: 'pending' })), 'owner record must be approved');
  await assertFails(setDoc(doc(as.owner(), 'driverApps', PH), rec({ src: 'join' })), 'must be marked office');
  await assertSucceeds(setDoc(doc(as.owner(), 'driverApps', PH), rec()));
  await assertSucceeds(setDoc(doc(as.owner(), 'driverApps', PH), { files: ['dlF', 'dlB'] }, { merge: true }));
  for (const k of ['photo', 'dlF', 'dlB', 'aadhaarF', 'aadhaarB', 'rcF', 'rcB', 'permit', 'permitB'])
    await assertSucceeds(setDoc(doc(as.owner(), 'driverApps', PH, 'files', k), { data: 'data:image/jpeg;base64,xx', at: 1, by: OWNER }));
  await assertFails(setDoc(doc(as.owner(), 'driverApps', PH, 'files', 'junk'), { data: 'x' }), 'unknown slot');
  await assertFails(setDoc(doc(as.owner(), 'driverApps', PH, 'files', 'photo'), { data: 'x'.repeat(1000001) }), 'too big');
  await assertFails(setDoc(doc(as.staff(), 'driverApps', PH, 'files', 'photo'), { data: 'x' }), 'staff cannot upload');
  await assertFails(setDoc(doc(as.other(), 'driverApps', PH, 'files', 'photo'), { data: 'x' }));
  await assertFails(getDoc(doc(as.other(), 'driverApps', PH, 'files', 'photo')), 'strangers cannot read');
  await assertSucceeds(getDoc(doc(as.owner(), 'driverApps', PH, 'files', 'photo')));
});

test('owner push token and server-only watch / alerts records', async () => {
  await assertSucceeds(setDoc(doc(as.owner(), 'staff', OWNER, 'private', 'push'), { fcm: 'tok', at: serverTimestamp() }));
  await assertFails(getDoc(doc(as.staff(), 'staff', OWNER, 'private', 'push')));
  await assertFails(setDoc(doc(as.staff(), 'staff', STAFF, 'private', 'push'), { fcm: 'tok' }));
  await assertFails(getDoc(doc(as.drv(), 'staff', OWNER, 'private', 'push')));
  for (const who of ['owner', 'staff', 'drv', 'cust']) {
    await assertFails(getDoc(doc(as[who](), 'watch', DRV)));
    await assertFails(setDoc(doc(as[who](), 'alerts', 'owner'), { x: 1 }));
  }
});

test('driver scorecard stats: office reads, nobody writes', async () => {
  await seed(db => setDoc(doc(db, 'stats', 'd20261127'), { [DRV]: { on: 10, act: 8, job: 2 } }));
  await assertSucceeds(getDoc(doc(as.owner(), 'stats', 'd20261127')));
  await assertSucceeds(getDoc(doc(as.staff(), 'stats', 'd20261127')));
  await assertFails(getDoc(doc(as.drv(), 'stats', 'd20261127')));
  await assertFails(getDoc(doc(as.cust(), 'stats', 'd20261127')));
  await assertFails(setDoc(doc(as.owner(), 'stats', 'd20261127'), { x: 1 }));
});

test('subscription plan: only the server (or the owner) sets it; a driver or staff cannot', async () => {
  await seed(db => setDoc(doc(db, 'drivers', DRV), { name: 'D', veh: 'mini', wallet: 500, online: false }));
  const plan = { plan: 'month', veh: 'mini', price: 1, from: new Date(), until: new Date(Date.now() + 864e5 * 30) };
  await assertFails(updateDoc(doc(as.drv(), 'drivers', DRV), { sub: plan }));
  await assertFails(updateDoc(doc(as.drv(), 'drivers', DRV), { sub: plan, wallet: 499 }));
  await assertFails(updateDoc(doc(as.staff(), 'drivers', DRV), { sub: plan }));
  await assertSucceeds(updateDoc(doc(as.owner(), 'drivers', DRV), { sub: plan }));
  await assertFails(addDoc(collection(as.drv(), 'ledger'), { type: 'sub', driverPhone: DRV, price: 1 }));
});

test('live: battery, charging and phone-off state from the driver app (1.0.19)', async () => {
  await seed(db => setDoc(doc(db, 'live', DRV), { lat: 12.9, lon: 79.1, online: true, updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(doc(as.drv(), 'live', DRV), { bat: 37, chg: false, pwr: 'on', updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(doc(as.drv(), 'live', DRV), { pwr: 'off', bat: 2, updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(as.drv(), 'live', DRV), { bat: 101 }));
  await assertFails(updateDoc(doc(as.drv(), 'live', DRV), { bat: 'full' }));
  await assertFails(updateDoc(doc(as.drv(), 'live', DRV), { pwr: 'maybe' }));
  await assertFails(updateDoc(doc(as.drv(), 'live', DRV), { chg: 'yes' }));
  await assertFails(updateDoc(doc(as.drv(), 'live', DRV2), { pwr: 'off' }));
});

test('live: the last ride push the phone received (1.0.21)', async () => {
  await seed(db => setDoc(doc(db, 'live', DRV), { lat: 12.9, lon: 79.1, online: true, updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(doc(as.drv(), 'live', DRV), { pk: 'bkAbc123', pkAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(as.drv(), 'live', DRV), { pk: 'x'.repeat(41) }));
  await assertFails(updateDoc(doc(as.drv(), 'live', DRV), { pk: 12 }));
  await assertFails(updateDoc(doc(as.drv(), 'live', DRV), { pkAt: 'now' }));
  await assertFails(updateDoc(doc(as.drv(), 'live', DRV2), { pk: 'bk1' }));
});

test('referral: credits and referrals are server-only; a booking may ask for a discount but never mark it held or paid', async () => {
  await seed(async db => { await setDoc(doc(db, 'credits', CPH), { bal: 30 }); await setDoc(doc(db, 'credits', '+919888888888'), { bal: 30 }); await setDoc(doc(db, 'referrals', CUST), { by: '+919888888888', amt: 30 }); });
  await assertSucceeds(getDoc(doc(as.cust(), 'credits', CPH)));
  await assertFails(getDoc(doc(as.cust(), 'credits', '+919888888888')), 'another customer\'s credit');
  await assertFails(setDoc(doc(as.cust(), 'credits', CPH), { bal: 1000 }), 'customer cannot give himself credit');
  await assertFails(updateDoc(doc(as.owner(), 'credits', CPH), { bal: 1000 }), 'server only, even the owner');
  await assertFails(getDoc(doc(as.cust(), 'referrals', CUST)));
  await assertSucceeds(getDoc(doc(as.owner(), 'referrals', CUST)));
  await assertSucceeds(getDoc(doc(as.staff(), 'credits', CPH)));
  await assertSucceeds(addDoc(collection(as.cust(), 'bookings'), booking({ tariff: { t: 'local' }, disc: 30 })));
  await assertFails(addDoc(collection(as.cust(), 'bookings'), booking({ tariff: { t: 'local' }, disc: 900 })), 'discount above ₹500');
  await assertFails(addDoc(collection(as.cust(), 'bookings'), booking({ tariff: { t: 'local' }, disc: 30, discHeld: true })), 'cannot mark the discount held');
  await assertFails(addDoc(collection(as.cust(), 'bookings'), booking({ tariff: { t: 'local' }, discPaid: true })));
});

test('GPS meter: the ride\'s driver uploads route chunks and the running km; nobody edits a chunk; others cannot write', async () => {
  const chunk = { n: 0, t0: 1700000000000, p: '12.97,79.13,0,8;12.969,79.13,3,8', src: 'app' };
  await assertSucceeds(setDoc(doc(as.drv(), 'bookings', 'b3', 'track', 'c000'), chunk));
  await assertFails(setDoc(doc(as.drv(), 'bookings', 'b3', 'track', 'c000'), { ...chunk, p: 'x' }), 'no rewriting a chunk');
  await assertFails(setDoc(doc(as.drv(), 'bookings', 'b1', 'track', 'c000'), chunk), 'not my ride (searching)');
  await assertFails(setDoc(doc(as.drv(), 'bookings', 'b2', 'track', 'c000'), chunk), 'my ride but not started');
  await assertFails(setDoc(doc(as.cust(), 'bookings', 'b3', 'track', 'c001'), { ...chunk, n: 1 }), 'customer cannot write');
  await assertFails(setDoc(doc(as.drv(), 'bookings', 'b3', 'track', 'zz'), chunk), 'bad chunk name');
  await assertFails(setDoc(doc(as.drv(), 'bookings', 'b3', 'track', 'c002'), { ...chunk, n: 2, p: 'x'.repeat(4100) }), 'too big');
  await assertSucceeds(getDoc(doc(as.cust(), 'bookings', 'b3', 'track', 'c000')), 'the rider sees the route');
  await assertFails(getDoc(doc(as.other(), 'bookings', 'b3', 'track', 'c000')));
  await assertSucceeds(updateDoc(doc(as.drv(), 'bookings', 'b3'), { meter: { km: 2.4, w: 1, src: 'app', at: serverTimestamp() } }));
  await assertFails(updateDoc(doc(as.drv(), 'bookings', 'b3'), { meter: { km: 99999 } }), 'absurd km');
  await assertFails(updateDoc(doc(as.drv(), 'bookings', 'b3'), { meter: { km: 2, fare: 1 } }), 'no other keys');
});

test('coupons: only the owner makes codes (valid values only); customers read one code; uses are server-only', async () => {
  const c = { on: true, type: 'amt', val: 50, max: 0, min: 0, limit: 100, used: 0, until: 0, first: false };
  await assertSucceeds(setDoc(doc(as.owner(), 'coupons', 'VELLORE50'), c));
  await assertFails(setDoc(doc(as.owner(), 'coupons', 'bad code'), c), 'code format');
  await assertFails(setDoc(doc(as.owner(), 'coupons', 'BIG900'), { ...c, val: 900 }), 'over ₹500');
  await assertFails(setDoc(doc(as.owner(), 'coupons', 'PCT150'), { ...c, type: 'pct', val: 150 }), 'over 100 %');
  await assertFails(setDoc(doc(as.staff(), 'coupons', 'STAFF10'), c), 'staff cannot make coupons');
  await assertFails(setDoc(doc(as.cust(), 'coupons', 'FREE100'), c), 'customer cannot make coupons');
  await assertFails(deleteDoc(doc(as.owner(), 'coupons', 'VELLORE50')), 'switch off, never delete');
  await assertSucceeds(getDoc(doc(as.cust(), 'coupons', 'VELLORE50')));
  await assertFails(getDocs(collection(as.cust(), 'coupons')), 'customers cannot list all codes');
  await assertFails(setDoc(doc(as.cust(), 'couponUses', 'VELLORE50_u-cust'), { code: 'VELLORE50' }));
  await assertSucceeds(addDoc(collection(as.cust(), 'bookings'), booking({ tariff: { t: 'local' }, coupon: 'VELLORE50', disc: 50 })));
  await assertFails(addDoc(collection(as.cust(), 'bookings'), booking({ tariff: { t: 'local' }, coupon: 'VELLORE50', discSrc: 'coupon' })), 'cannot mark the coupon as accepted');
});

test('2-tap login: a driver writes only a sane session id; staff cannot block or write the reason; OTP counters are server-only', async () => {
  await assertSucceeds(setDoc(doc(as.drv(), 'driverSess', DRV), { id: 'abcdefgh12345678', at: serverTimestamp() }));
  await assertSucceeds(getDoc(doc(as.drv(), 'driverSess', DRV)));
  await assertFails(setDoc(doc(as.drv(), 'driverSess', DRV), { id: 'x' }), 'too short');
  await assertFails(setDoc(doc(as.drv(), 'driverSess', DRV), { id: 'abc def ghi jkl' }), 'odd characters');
  await assertFails(setDoc(doc(as.drv(), 'driverSess', DRV), { id: 'abcdefgh12345678', online: true }), 'nothing else');
  await assertFails(setDoc(doc(as.drv2(), 'driverSess', DRV), { id: 'abcdefgh12345678' }), 'not another driver');
  await assertFails(getDoc(doc(as.drv2(), 'driverSess', DRV)));
  await assertFails(setDoc(doc(as.cust(), 'driverSess', CPH), { id: 'abcdefgh12345678' }), 'only drivers');
  await assertFails(updateDoc(doc(as.drv(), 'drivers', DRV), { sess: 'abcdefgh12345678' }), 'not on the driver record');
  await assertFails(updateDoc(doc(as.drv(), 'drivers', DRV), { blockWhy: '' }));
  await assertFails(updateDoc(doc(as.staff(), 'drivers', DRV), { blockWhy: 'x' }));
  await assertSucceeds(updateDoc(doc(as.owner(), 'drivers', DRV), { blocked: true, blockWhy: 'Insurance expired' }));
  for (const who of ['owner', 'staff', 'drv', 'cust']) {
    await assertFails(getDoc(doc(as[who](), 'otpRate', '+919999900002')), who);
    await assertFails(setDoc(doc(as[who](), 'otpRate', '+919999900002'), { t: [] }), who);
  }
});
