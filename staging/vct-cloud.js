// Vellore Call Taxi — shared Firebase layer for the customer, driver and office apps.
// Loaded as a module; resolves window.__cloud(api). If anything fails the apps fall back to demo mode.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth, RecaptchaVerifier, signInWithPhoneNumber, onAuthStateChanged, signOut, PhoneAuthProvider, signInWithCredential, signInWithCustomToken,
  GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  getFirestore, initializeFirestore, persistentLocalCache, persistentMultipleTabManager, doc, getDoc, getDocFromCache, getDocFromServer, getDocs, setDoc, updateDoc, addDoc, deleteDoc,
  disableNetwork, enableNetwork, collection, query, where, orderBy, limit, onSnapshot, serverTimestamp, increment, runTransaction, writeBatch,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { firebaseConfig, VCT_ENV, APPCHECK_SITE_KEY } from './firebase-config.js';

if (!firebaseConfig) throw new Error('no Firebase config for ' + VCT_ENV + ' (see firebase-config.js)');
const app = initializeApp(firebaseConfig);
// TEST copy (velloretaxi.app/staging/, separate Firebase project): a red banner so nobody mistakes it for the real app
if (VCT_ENV === 'staging' && typeof document !== 'undefined') {
  const show = () => { if (document.getElementById('vct-testbar')) return; const b = document.createElement('div'); b.id = 'vct-testbar';
    b.textContent = 'TEST · சோதனை — real bookings are NOT made here';
    b.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;background:#C23B3B;color:#fff;font:700 11px/18px system-ui,sans-serif;text-align:center;pointer-events:none;opacity:.92';
    document.body.appendChild(b); };
  if (document.body) show(); else addEventListener('DOMContentLoaded', show);
}
// App Check first, so every database / function call carries the proof that it comes from our site.
// Loaded only when a site key is set; a failure here never stops the app (the server decides what to enforce).
let appCheckOn = false;
// v165 (30 Nov 2026): the website's SMS login check (reCAPTCHA v2, RecaptchaVerifier) is started only after App Check's own
// reCAPTCHA (Enterprise) script has finished loading — or after APPCHECK_WAIT_MS. Loaded at the same time, the first verifier failed
// with auth/internal-error (3 of 19 runs; every run when the App Check script was 4 s late). See docs/BUGS.md #2.
const APPCHECK_WAIT_MS = 8000;
let appCheckReady = Promise.resolve();
// Inside the Play Store app (2-tap login build) the proof comes from Google Play Integrity through the VctAuth plugin.
const natAuth = (() => { try { const C = window.Capacitor; return C && C.isNativePlatform && C.isNativePlatform() && C.isPluginAvailable && C.isPluginAvailable('VctAuth') ? C.Plugins.VctAuth : null; } catch (e) { return null; } })();
if (APPCHECK_SITE_KEY || natAuth) {
  try {
    const ac = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-check.js');
    const provider = natAuth
      ? new ac.CustomProvider({ getToken: async () => { const t = await natAuth.appCheck(); return { token: t.token, expireTimeMillis: t.exp }; } })
      : new ac.ReCaptchaEnterpriseProvider(APPCHECK_SITE_KEY);
    const appCheck = ac.initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: true });
    appCheckOn = true;
    // the Play Store app (native provider) loads no reCAPTCHA and signs in natively: nothing to wait for there
    // Wait for the reCAPTCHA Enterprise script itself (grecaptcha.enterprise.execute), not for an App Check token: a token
    // saved from an earlier visit comes back at once while that script is still loading (measured 30 Nov), and the race stays.
    if (!natAuth) appCheckReady = new Promise(res => {
      const t0 = Date.now();
      const iv = setInterval(() => {
        const g = window.grecaptcha, e = g && g.enterprise;
        if (e && typeof e.execute === 'function') { clearInterval(iv); try { e.ready(() => res()); } catch (x) { res(); } }
        else if (Date.now() - t0 > APPCHECK_WAIT_MS) { clearInterval(iv); res(); }
      }, 100);
    });
    void appCheck;
  } catch (e) { console.warn('app check', e); }
}
const auth = getAuth(app);
auth.languageCode = 'ta';
// Offline cache: a trip closed or a request written with no signal is kept on the phone and sent when the
// network returns (even if the app was closed). Falls back to memory-only where the browser has no storage.
let db;
try { db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }); }
catch (e) { console.warn('offline cache off', e); db = getFirestore(app); }

let natVid = null, verifier = null, confirmation = null, verifierUsed = false, verifierReady = null, prepRun = 0;
// v163: a failed security check is written to the `errors` list (stage, error code, first stack lines) through core/report.js.
// Logging only: nothing in the sign-in steps changes.
const otpLog = (stage, e) => { try { window.dispatchEvent(new ErrorEvent('error', { message: ('otp ' + stage + ': ' + String((e && (e.code || e.message)) || e) + (e && e.stack ? ' | ' + String(e.stack).split('\n').slice(0, 4).join(' < ') : '')).slice(0, 900), filename: 'vct-cloud.js', lineno: 0 })); } catch (_) {} };
function recaptchaBox() {
  let el = document.getElementById('vct-recaptcha');
  if (!el) { el = document.createElement('div'); el.id = 'vct-recaptcha'; el.style.cssText = 'position:fixed;left:0;bottom:0;z-index:99'; document.body.appendChild(el); }
  return el;
}

getRedirectResult(auth).catch(() => {});

const toMs = (v) => (v && typeof v.toMillis === 'function') ? v.toMillis() : (typeof v === 'number' ? v : 0);

const api = {
  live: true,
  env: VCT_ENV,
  appCheck: () => appCheckOn,
  // web push for the driver app (loaded only when used). Returns the device token or null.
  async pushToken(vapidKey, swUrl, scope) {
    try {
      const m = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging.js');
      if (!(await m.isSupported())) return null;
      const reg = await navigator.serviceWorker.register(swUrl, { scope });
      return await m.getToken(m.getMessaging(app), { vapidKey, serviceWorkerRegistration: reg });
    } catch (e) { console.warn('push', e); return null; }
  },
  // native Android app (Capacitor wrapper built with Firebase config): FCM token through the native plugin
  nativePush() { const C = window.Capacitor; return !!(C && C.isNativePlatform && C.isNativePlatform() && /VCTPush/.test(navigator.userAgent)); },
  async nativePushToken() {
    if (!api.nativePush()) return null;
    try {
      // the page comes from velloretaxi.app: no @capacitor/core here, so registerPlugin may be missing → native bridge calls
      const C = window.Capacitor, PN = typeof C.registerPlugin === 'function' ? C.registerPlugin('PushNotifications') : new Proxy({}, { get: (_, m) => m === 'then' ? undefined
        : m === 'addListener' ? (ev, cb) => Promise.resolve(C.addListener('PushNotifications', ev, cb)) : (o) => C.nativePromise('PushNotifications', String(m), o || {}) });
      let p = await PN.checkPermissions();
      if (p.receive !== 'granted') { p = await PN.requestPermissions(); if (p.receive !== 'granted') return null; }
      try { await PN.createChannel({ id: 'rides', name: 'Ride alerts', description: 'Ride and trip alerts', importance: 5, visibility: 1, vibration: true, lights: true }); } catch (e) { /* older Android */ }
      return await new Promise(res => {
        const tm = setTimeout(() => res(null), 15000);
        PN.addListener('registration', x => { clearTimeout(tm); res(x && x.value || null); });
        PN.addListener('registrationError', () => { clearTimeout(tm); res(null); });
        PN.register().catch(() => { clearTimeout(tm); res(null); });
      });
    } catch (e) { console.warn('native push', e); return null; }
  },
  // Cloud Functions callable (loaded only when used), e.g. call('verifyPin', {bookingId, pin}) → the function's result
  async call(name, data, region = 'asia-south1') {
    const m = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-functions.js');
    const r = await m.httpsCallable(m.getFunctions(app, region), name, { timeout: 15000 })(data);
    return r.data;
  },
  auth, db,
  fs: { doc, getDoc, getDocFromCache, getDocFromServer, disableNetwork, enableNetwork, getDocs, setDoc, updateDoc, addDoc, deleteDoc, collection, query, where, orderBy, limit, onSnapshot, serverTimestamp, increment, runTransaction, writeBatch },
  toMs,
  get user() { return auth.currentUser; },
  // public web config bits the Android driver app needs to send the position itself (NativeLive): not secrets
  fbcfg() { return { apiKey: firebaseConfig.apiKey, project: firebaseConfig.projectId }; },
  get phone() { return auth.currentUser ? auth.currentUser.phoneNumber : null; },
  // Get the invisible security check ready while the person types the number, so "Send OTP" goes out at once.
  // Safe to call many times; never throws.
  prepOtp() {
    if (verifierReady && !verifierUsed) return verifierReady;   // one check in preparation or ready and unused
    verifierUsed = false; const run = ++prepRun;
    verifierReady = appCheckReady.then(() => {
      if (run !== prepRun) return;
      try { if (verifier) verifier.clear(); } catch (e) {}
      verifier = null;
      recaptchaBox().innerHTML = '<div id="vct-recaptcha-inner"></div>';
      const v = new RecaptchaVerifier(auth, 'vct-recaptcha-inner', { size: 'invisible' });
      verifier = v;
      return v.render().then(() => { }, (e) => { console.warn('otp prep', e); otpLog('prep-render', e); if (verifier === v) verifier = null; });
    }).catch((e) => { console.warn('otp prep', e); otpLog('prep-create', e); verifier = null; });
    return verifierReady;
  },
  // phone10: 10 digits without +91
  async sendOtp(phone10) {
    if (!verifier || verifierUsed) api.prepOtp();
    if (verifierReady) await verifierReady;
    if (!verifier) {   // preparing failed: one fresh try (App Check has finished by now), errors go to the caller as before
      await appCheckReady;
      recaptchaBox().innerHTML = '<div id="vct-recaptcha-inner"></div>';
      verifier = new RecaptchaVerifier(auth, 'vct-recaptcha-inner', { size: 'invisible' });
    }
    verifierUsed = true;   // a check is used once; the next send makes a new one
    natVid = null;
    confirmation = await signInWithPhoneNumber(auth, '+91' + phone10, verifier);
    return true;
  },
  // 2-tap login in the Play Store app: the native SDK sent the OTP (no reCAPTCHA); its verification id signs in here
  nativeVid(vid) { natVid = vid || null; confirmation = null; },
  async customLogin(token) { return (await signInWithCustomToken(auth, token)).user; },
  async verifyOtp(code) {
    if (natVid) return (await signInWithCredential(auth, PhoneAuthProvider.credential(natVid, String(code)))).user;
    if (!confirmation) throw new Error('no-otp');
    const cred = await confirmation.confirm(code);
    return cred.user;
  },
  // Sign in with Google (no SMS needed). Popup first; full-page redirect if the popup is blocked.
  async googleLogin() {
    const p = new GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' });
    try { return (await signInWithPopup(auth, p)).user; }
    catch (e) {
      const c = (e && e.code) || '';
      if (c === 'auth/popup-blocked' || c === 'auth/operation-not-supported-in-this-environment' || c === 'auth/web-storage-unsupported') { await signInWithRedirect(auth, p); return null; }
      throw e;
    }
  },
  waitUser() {
    return new Promise((res) => { const off = onAuthStateChanged(auth, (u) => { off(); res(u); }); });
  },
  onUser(cb) { return onAuthStateChanged(auth, cb); },
  logout() { return signOut(auth); },
  errText(e, ta) {
    const c = (e && e.code) || '';
    const m = {
      'auth/invalid-verification-code': ['OTP தவறு. மறுபடி பாருங்க', 'Wrong OTP. Please check it'],
      'auth/code-expired': ['OTP காலாவதி ஆயிடுச்சு. மறுபடி அனுப்புங்க', 'The OTP expired. Send a new one'],
      'auth/too-many-requests': ['ரொம்ப முறை முயற்சி. கொஞ்ச நேரம் கழிச்சு முயற்சி பண்ணுங்க', 'Too many attempts. Try again later'],
      'auth/quota-exceeded': ['இன்றைய SMS அளவு முடிஞ்சது. நாளை முயற்சி பண்ணுங்க', 'Today’s SMS limit is used up. Try tomorrow'],
      'auth/invalid-phone-number': ['நம்பர் சரியா இல்லை', 'That number is not valid'],
      'auth/network-request-failed': ['Internet இல்லை. Connection-ஐ பாருங்க', 'No internet. Check your connection'],
      'auth/captcha-check-failed': ['பாதுகாப்பு check தோல்வி. Page-ஐ refresh பண்ணுங்க', 'Security check failed. Refresh the page'],
      'permission-denied': ['அனுமதி இல்லை', 'Permission denied'],
      'auth/popup-closed-by-user': ['Google login நிறுத்தப்பட்டது', 'Google sign-in was closed'],
      'auth/cancelled-popup-request': ['Google login நிறுத்தப்பட்டது', 'Google sign-in was closed'],
      'auth/operation-not-allowed': ['இந்த login முறை இன்னும் on பண்ணல (Firebase)', 'This sign-in method is not turned on yet (Firebase)'],
      'auth/unauthorized-domain': ['இந்த website-க்கு அனுமதி இல்லை (Firebase)', 'This website is not authorised (Firebase)'],
    };
    const hit = m[c] || m[(c.split('/')[1] || '')];
    return hit ? (ta ? hit[0] : hit[1]) : (ta ? 'ஏதோ பிரச்சனை. மறுபடி முயற்சி பண்ணுங்க' : 'Something went wrong. Please try again') + (c ? ` (${c})` : '');
  },
};

if (window.__cloud) window.__cloud(api);
export { api };
