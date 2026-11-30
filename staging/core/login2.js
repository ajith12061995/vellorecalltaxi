/* VCT core · login2: the 2-tap phone login shared by the customer and the driver app (owner 28 Nov, "Rapido level").
   Happy path in the Play Store app: open → Google's "choose your number" popup opens by itself → tap the number →
   the OTP goes out at once → Android reads the SMS → signed in. No typing, no Next / Verify button.
   - native (Play Store app with the VctAuth plugin): number popup, OTP sent by the native Firebase SDK (no reCAPTCHA),
     SMS read by Android (SMS Retriever); "instant" sign-in exchanged on the server (nativeLogin)
   - website / older app: the same screens; the number is typed (auto-sends at the 10th digit), web reCAPTCHA OTP,
     SMS User Consent where the old app has it
   - before every OTP: loginCheck on the server (5 OTPs per number and per device in an hour; the driver app only for
     numbers the office added — never an SMS to an unknown number)
   - wrong code: shake, clear, message; 5 wrong → 10 minutes wait (this phone)
   The page passes its own helpers (opts below); this file only draws into the page's #app with the page's styles. */
const VCTLOGIN = (() => {
  const T0 = (window.performance && performance.timeOrigin) || Date.now(), marks = {};
  const dbg = () => { try { return !!(window.VCT_DEBUG || localStorage.getItem('vct-debug')) } catch (e) { return false } };
  function mark(k) { marks[k] = Math.round(Date.now() - T0); if (dbg()) console.log('[login] ' + k + ' at ' + marks[k] + ' ms'); }
  const nat = () => { try { const C = window.Capacitor; return C && C.isNativePlatform && C.isNativePlatform() && C.isPluginAvailable && C.isPluginAvailable('VctAuth') ? C.Plugins.VctAuth : null } catch (e) { return null } };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const ls = { get(k) { try { return localStorage.getItem(k) } catch (e) { return null } }, set(k, v) { try { localStorage.setItem(k, v) } catch (e) { } }, del(k) { try { localStorage.removeItem(k) } catch (e) { } } };
  const dev = () => { let d = ls.get('vct-dev'); if (!d || !/^[A-Za-z0-9]{16}$/.test(d)) { d = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 56]).join(''); ls.set('vct-dev', d) } return d };
  const mask = p => p.slice(0, 2) + 'XXXXXX' + p.slice(8);
  // the number from Google's popup can come with a wrong country code (a SIM saved as "916374413828" on a phone set to
  // English (UK) comes back as "+44916374413828"): an Indian mobile is the last 10 digits when they start with 6–9
  const strip = s => { let d = String(s || '').replace(/\D/g, ''); if (d.length > 10 && /[6-9]\d{9}$/.test(d)) d = d.slice(-10); return d };
  const okPhone = p => /^[6-9]\d{9}$/.test(p);
  const LOCK_N = 5, LOCK_MS = 10 * 60e3;
  const lockLeft = p => { const u = +ls.get('vct-otplock-' + p) || 0; return u > Date.now() ? u - Date.now() : 0 };
  let O = null, phone = '', mode = 'sms', sending = false, listeners = [], tries = 0, timer = null, verifying = false;
  const L = (ta, en) => O.lang() === 'ta' ? ta : en;
  const CSS = `.l2over{position:fixed;inset:0;background:rgba(255,255,255,.72);display:flex;align-items:center;justify-content:center;z-index:9000}
.l2over i{width:44px;height:44px;border-radius:50%;border:4px solid rgba(0,0,0,.12);border-top-color:var(--navy,#0B4A36);animation:l2spin .8s linear infinite}
@keyframes l2spin{to{transform:rotate(360deg)}}@keyframes l2shake{10%,90%{transform:translateX(-2px)}20%,80%{transform:translateX(4px)}30%,50%,70%{transform:translateX(-8px)}40%,60%{transform:translateX(8px)}}
.l2shake{animation:l2shake .45s}.l2sent{margin:0;font-size:15px}.l2sent b{letter-spacing:.04em}.l2rs{display:flex;gap:14px;align-items:center;flex-wrap:wrap;font-size:14px}
.l2card{display:flex;flex-direction:column;gap:12px;text-align:center;align-items:center;padding:24px 4px}.l2card h2{margin:0}.l2card p{margin:0}
.l2over.l2top{flex-direction:column;justify-content:flex-start;gap:14px;padding:14px}
.l2help{background:#fff;border-radius:14px;box-shadow:0 6px 24px rgba(0,0,0,.2);padding:14px 16px;max-width:420px;width:100%;box-sizing:border-box;display:flex;flex-direction:column;gap:8px;text-align:left;font-size:15px;line-height:1.4}
.l2help small{color:#555;font-size:13.5px}.l2hb{display:flex;gap:8px;flex-wrap:wrap;margin-top:4px}
.l2hb a,.l2hb button{font:inherit;font-weight:700;font-size:14px;padding:10px 14px;border-radius:10px;border:1.5px solid var(--navy,#0B4A36);background:var(--navy,#0B4A36);color:#fff;text-decoration:none;cursor:pointer}
.l2hb button{background:#fff;color:var(--navy,#0B4A36)}`;
  function css() { if (document.getElementById('l2css')) return; const s = document.createElement('style'); s.id = 'l2css'; s.textContent = CSS; document.head.appendChild(s) }
  function busy(on) { let o = document.getElementById('l2over'); if (on && !o) { o = document.createElement('div'); o.id = 'l2over'; o.className = 'l2over'; o.innerHTML = '<i role="progressbar" aria-label="…"></i>'; document.body.appendChild(o) } else if (!on && o) o.remove() }
  function off() { listeners.forEach(h => { try { h.remove() } catch (e) { } }); listeners = []; clearInterval(timer); timer = null; busy(false) }
  function err(m) { const e = document.getElementById('e'); if (e) e.textContent = m || '' }
  const cl = () => O.cl();
  /* ---------- v163: measurement + "never an endless spinner" (no change to the sign-in steps) ---------- */
  const ev = (s, why) => { try { if (window.VCTF) window.VCTF(s, why) } catch (e) { } };   // funnel rows (customer app only)
  const inApp = () => /FBAN|FBAV|FB_IAB|FBIOS|Instagram|WhatsApp/i.test(navigator.userAgent || '');
  // Google's picture puzzle ("select all images…") is open on the page
  const puzzleBox = () => { try { for (const f of document.querySelectorAll('iframe[src*="/bframe"]')) { const r = f.getBoundingClientRect(); if (r.width < 100 || r.height < 100 || r.top < -2000) continue;
    let vis = true; for (let p = f.parentElement, i = 0; p && i < 3; p = p.parentElement, i++) { const c = getComputedStyle(p); if (c.visibility === 'hidden' || c.display === 'none' || c.opacity === '0') { vis = false; break } }
    if (vis) return r } } catch (e) { } return null };
  const challengeOpen = () => !!puzzleBox();
  // one line in Office → errors for every failed send / verify: stage, error code, puzzle open or not, browser kind, seconds, stack
  function failLog(stage, e, t0) { try { const c = String((e && (e.code || e.message)) || e || '');
    const st = e && e.stack ? ' | ' + String(e.stack).split('\n').slice(0, 4).join(' < ') : '';
    window.dispatchEvent(new ErrorEvent('error', { message: ('login ' + stage + ': ' + c + ' | br=' + ((window.VCTF && window.VCTF.br) || '') + ' challenge=' + (challengeOpen() ? 1 : 0) + ' sec=' + (t0 ? Math.round((Date.now() - t0) / 1000) : 0) + st).slice(0, 900), filename: 'core/login2.js', lineno: 0 })) } catch (_) { } }
  function help(kind) {
    const o = document.getElementById('l2over'); if (!o) return; let h = o.querySelector('.l2help');
    if (!kind) { if (h) h.remove(); o.classList.remove('l2top'); return }
    if (h && h.dataset.k === kind) return;
    if (!h) { h = document.createElement('div'); h.className = 'l2help'; h.setAttribute('role', 'alert'); o.appendChild(h) }
    o.classList.add('l2top'); h.dataset.k = kind;
    const lk = window.APPGET && window.APPGET.links ? window.APPGET.links() : {};
    h.innerHTML = `<b>${kind === 'chx' ? L('படச் சோதனை முடியலை', 'The image check did not finish') : L('OTP அனுப்ப நேரம் ஆகுது', 'Sending the OTP is taking long')}</b>
      <small>${kind === 'chx' ? L('OTP இன்னும் அனுப்பப்படலை. மறுபடி முயற்சி பண்ணுங்க, அல்லது கீழே உள்ளதை பயன்படுத்துங்க.', 'The OTP has not been sent yet. Try again, or use one of these.')
        : L('Internet மெதுவா இருக்கலாம். கொஞ்சம் காத்திருங்க, அல்லது கீழே உள்ளதை முயற்சி பண்ணுங்க.', 'The internet may be slow. Wait a little, or try one of these.')}</small>
      <div class="l2hb">${lk.play ? `<a id="l2play" href="${esc(lk.play)}">${L('App-ஐ download பண்ணுங்க', 'Get our app')}</a>` : ''}${lk.chrome ? `<a id="l2chrome" href="${esc(lk.chrome)}">${L('Chrome-ல திற', 'Open in Chrome')}</a>` : ''}<button type="button" id="l2again">${L('மறுபடி முயற்சி', 'Try again')}</button></div>`;
    h.querySelector('#l2again').onclick = () => { try { location.reload() } catch (e) { } };
  }
  // v164: a one-line hint while Google's picture puzzle is open. It never covers the puzzle: it goes in the free space above or
  // below it, takes no taps (pointer-events: none), and is hidden when the puzzle leaves no room (very short screens).
  function hint(r) {
    let el = document.getElementById('l2hint');
    if (!r) { if (el) el.remove(); return }
    const H = 40, vh = window.innerHeight || 0, top = r.top >= H + 6 ? Math.max(4, r.top - H - 4) : vh - r.bottom >= H + 6 ? r.bottom + 4 : -1;
    if (top < 0) { if (el) el.remove(); return }
    if (!el) { el = document.createElement('div'); el.id = 'l2hint'; el.setAttribute('role', 'status'); document.body.appendChild(el) }
    el.textContent = L('OTP பெற படச் சோதனையை முடிங்க', 'Complete the image check to get the OTP');
    el.style.cssText = `position:fixed;left:50%;transform:translateX(-50%);top:${Math.round(top)}px;height:${H}px;max-width:94vw;box-sizing:border-box;padding:0 14px;display:flex;align-items:center;justify-content:center;border-radius:20px;background:#0B4A36;color:#fff;font:600 14px/1.2 system-ui,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none;z-index:2147483646;box-shadow:0 4px 14px rgba(0,0,0,.25)`;
  }
  // while the website waits for the SMS to be sent:
  //  - puzzle open → only the small hint (our card would be hidden behind Google's puzzle on a phone, so it is not shown)
  //  - puzzle closed / expired and the OTP still not sent after 1.5 s → our card at once ("did not finish" + Chrome / app / Try again)
  //  - no puzzle and more than 10 s → "taking long" card
  // Returns the stop function.
  function sendWatch() {
    const t0 = Date.now(), SLOW = +window.VCT_SLOW_MS || 10000, GRACE = +window.VCT_CHX_MS || 1500; let shown = '', seenCh = false, closedAt = 0;
    const iv = setInterval(() => {
      const r = puzzleBox();
      if (r) { if (!seenCh) { seenCh = true; ev('otp_challenge') } closedAt = 0; if (shown) { shown = ''; help('') } hint(r); return }
      hint(null);
      if (seenCh) { if (!closedAt) closedAt = Date.now(); if (Date.now() - closedAt >= GRACE && shown !== 'chx') { shown = 'chx'; help('chx') } }
      else if (Date.now() - t0 > SLOW && shown !== 'slow') { shown = 'slow'; ev('otp_slow'); help('slow') }
    }, 500);
    return () => { clearInterval(iv); hint(null); help('') };
  }
  // v164: after a failed send on the website, the same ways forward under the error line (Chrome / app / Try again)
  function failHelp() {
    const e = document.getElementById('e'); if (!e || nat() || document.getElementById('l2fh')) return;
    const lk = window.APPGET && window.APPGET.links ? window.APPGET.links() : {};
    const d = document.createElement('div'); d.id = 'l2fh'; d.className = 'l2hb'; d.style.margin = '8px 0 0';
    d.innerHTML = `${lk.play ? `<a href="${esc(lk.play)}">${L('App-ஐ download பண்ணுங்க', 'Get our app')}</a>` : ''}${lk.chrome ? `<a href="${esc(lk.chrome)}">${L('Chrome-ல திற', 'Open in Chrome')}</a>` : ''}<button type="button" id="l2fagain">${L('மறுபடி முயற்சி', 'Try again')}</button>`;
    e.insertAdjacentElement('afterend', d);
    d.querySelector('#l2fagain').onclick = () => { try { location.reload() } catch (x) { } };
  }
  /* An OTP on its way, kept for 5 minutes: some phones (owner's 29 Nov recording) push the app behind the home screen when
     the "Allow" popup opens and then reload it, which lost the OTP screen. The reloaded page comes back to it. */
  const PEND = 'vct-otp-pend', PEND_MS = 5 * 60e3;
  const pend = {
    save(p, vid) { ls.set(PEND, JSON.stringify({ app: O.app, phone: p, vid, at: Date.now() })) },
    get() { try { const x = JSON.parse(ls.get(PEND) || 'null'); return x && x.app === O.app && x.vid && okPhone(x.phone) && Date.now() - x.at < PEND_MS && Date.now() >= x.at ? x : null } catch (e) { return null } },
    del() { ls.del(PEND) }
  };

  /* ---------- 1. phone ---------- */
  function phoneScreen(autoHint) {
    off(); css(); mark('phone-screen'); ev('login_screen_shown');
    O.go(`<section class="screen"><div class="hero pad">${O.header || ''}<h1>${esc(L(O.title[0], O.title[1]))}</h1>${O.sub ? `<p>${esc(L(O.sub[0], O.sub[1]))}</p>` : ''}
      <div class="lang2"><button data-l="ta" class="${O.lang() === 'ta' ? 'on' : ''}">தமிழ்</button><button data-l="en" class="${O.lang() === 'en' ? 'on' : ''}">English</button></div></div>
     <div class="body pad">${!nat() && inApp() ? '<div id="appget" hidden></div>' : ''}<label class="muted" for="ph" style="font-weight:600">${L('மொபைல் நம்பர்', 'Mobile number')}</label>
      <div class="field"><span class="cc">+91</span><input id="ph" inputmode="numeric" maxlength="10" autocomplete="tel" value="${esc(phone)}" placeholder="98765 43210"></div>
      <div class="err" id="e"></div>${O.below ? O.below(L) : ''}<div style="flex:1"></div>
      ${nat() ? '' : `<button class="btn" id="go" ${okPhone(phone) ? '' : 'disabled'}>${L('OTP அனுப்பு', 'Get OTP')}</button>`}${O.extra ? O.extra(L) : ''}</div></section>`, () => {
      document.querySelectorAll('[data-l]').forEach(b => b.onclick = () => { O.setLang(b.dataset.l); phoneScreen(false) });
      const ph = document.getElementById('ph'), go = document.getElementById('go');
      ph.oninput = () => { ph.value = strip(ph.value).slice(0, 10); err(''); if (go) go.disabled = ph.value.length !== 10; if (ph.value.length === 10 && nat()) submit(ph.value) };   // the app sends at the 10th digit; the website keeps its Get OTP button
      if (go) go.onclick = () => submit(ph.value);
      if (O.bind) O.bind();
      const n = nat();
      if (n && autoHint) setTimeout(() => {      // Google's number picker at once; closing it leaves the keypad
        mark('popup-asked');
        n.hint().then(r => { mark('popup-answered'); if (r && r.phone) { const p = strip(r.phone); ph.value = p; if (okPhone(p)) submit(p); else err(L('இந்த நம்பர் சரியில்லை. Type பண்ணுங்க', 'This number is not valid. Please type it')) } else ph.focus() })
          .catch(() => ph.focus());
      }, 150);
      else setTimeout(() => ph.focus(), 250);
    });
  }
  // via: 'wa' (default, our own OTP on WhatsApp) or 'sms' (Firebase SMS: the fallback, or when WhatsApp is not set up)
  // WhatsApp OTP first: OFF until Meta allows the vct_otp authentication template (29 Nov: "no permission to create").
  // Turn on with WA_OTP = true in a release, together with waConfig/main.otp=true and the waOtpSend/otpVerify deploy.
  const WA_OTP = false;
  const waFirst = () => WA_OTP || window.VCT_WA_OTP === true;   // tests switch it on per page
  async function submit(p, resend, via) {
    p = strip(p);
    if (!okPhone(p)) { err(L('சரியான 10 இலக்க மொபைல் நம்பர் போடுங்க (6–9-ல தொடங்கணும்)', 'Enter a valid 10-digit mobile number (starts with 6–9)')); return }
    if (sending) return;
    const lk = lockLeft(p);
    if (lk) { err(L(`பல தடவை தப்பான OTP. ${Math.ceil(lk / 60e3)} நிமிஷம் கழிச்சு முயற்சி பண்ணுங்க`, `Too many wrong codes. Try again in ${Math.ceil(lk / 60e3)} min`)); return }
    sending = true; phone = p; O.setPhone(p); busy(true); err(''); let t0 = 0;
    try {
      if (cl()) {
        let ck = null;
        if (via !== 'sms' && waFirst()) {
          try { ck = await cl().call('waOtpSend', { phone: p, app: O.app, dev: dev(), lang: O.lang() }) } catch (e) { ck = null; console.warn('waOtpSend', e) }
          if (ck && ck.ok === false) { busy(false); sending = false; return refused(ck) }
          if (ck && ck.via === 'wa') {
            mode = 'wa'; mark('otp-sent'); busy(false); sending = false;
            if (resend) { O.toast(L('WhatsApp-ல மறுபடி அனுப்பியாச்சு', 'Sent again on WhatsApp')); startTimer(); return }
            return otpScreen();
          }
        }
        mode = 'sms';
        if (!ck) {   // WhatsApp OTP not reachable (or SMS asked): the same server check before the SMS
          try { ck = await cl().call('loginCheck', { phone: p, app: O.app, dev: dev() }) } catch (e) { ck = null; console.warn('loginCheck', e) }
          if (ck && ck.ok === false) { busy(false); sending = false; return refused(ck) }
        }
        ev('otp_requested'); t0 = Date.now();
        const n = nat();
        if (n) {
          // Android "Allow" popup (SMS User Consent, plugin SmsOtp): Firebase's SMS carries no app hash, so its own reader
          // never fires; this one reads the single SMS after the person taps Allow. Started BEFORE the send; a resend replaces it.
          const consent = window.VCTOTP ? VCTOTP.native() : null;
          let r;
          try { r = await n.send({ phone: p, resend: !!resend }) } catch (e) { if (window.VCTOTP) VCTOTP.stop(); throw e }
          mark('otp-sent'); ev('otp_sent');
          if (r && r.vid) { cl().nativeVid(r.vid); pend.save(p, r.vid) }
          if (r && r.instant) { if (window.VCTOTP) VCTOTP.stop() }
          else if (consent) consent.then(c => { if (c) { mark('otp-autofilled'); fillCode(c) } });
        } else {
          const consent = !resend && window.VCTOTP ? VCTOTP.native() : null;
          const stop = sendWatch();
          try { await cl().sendOtp(p) } finally { stop() }
          mark('otp-sent'); ev('otp_sent');
          if (consent) consent.then(c => { if (c) fillCode(c) });
        }
      }
      busy(false); sending = false;
      if (resend) { O.toast(L('OTP மறுபடி அனுப்பியாச்சு', 'OTP sent again')); startTimer(); return }
      otpScreen();
    } catch (e) {
      busy(false); sending = false;
      const c = (e && (e.code || e.message)) || '';
      ev('login_failed', 'send:' + c); if (c !== 'invalid-phone' && c !== 'auth/invalid-phone-number') failLog('send', e, t0);
      if (nat() && !resend && phone && c !== 'invalid-phone' && c !== 'auth/invalid-phone-number') {   // 1.0.37: first SMS failed/throttled
        mark('otp-send-failed'); resendNow = true; otpScreen();
        err(c === 'too-many-requests' ? L('SMS இப்போ அனுப்ப முடியலை. "SMS மறுபடி அனுப்பு" அழுத்துங்க', 'The SMS could not be sent now. Tap "Resend SMS"')
          : L('OTP அனுப்ப முடியலை. "SMS மறுபடி அனுப்பு" அழுத்துங்க', 'Could not send the OTP. Tap "Resend SMS"'));
        return;
      }
      err(c === 'too-many-requests' || c === 'auth/too-many-requests' ? L('ரொம்ப முறை முயற்சி. கொஞ்ச நேரம் கழிச்சு முயற்சி பண்ணுங்க', 'Too many attempts. Try again later')
        : c === 'network' || c === 'auth/network-request-failed' ? L('Internet இணைப்பு இல்லை. பார்த்துட்டு மறுபடி முயற்சி பண்ணுங்க', 'No internet. Check it and try again')
        : c === 'invalid-phone' || c === 'auth/invalid-phone-number' ? L('இந்த நம்பர் சரியில்லை', 'This number is not valid')
        : cl() ? cl().errText(e, O.lang() === 'ta') : String(c));
      if (c !== 'invalid-phone' && c !== 'auth/invalid-phone-number' && c !== 'too-many-requests' && c !== 'auth/too-many-requests') failHelp();
    }
  }
  function refused(ck) {
    if (ck.why === 'rate') { const m = Math.max(1, Math.ceil((+ck.wait || 3600) / 60)); err(L(`இந்த நம்பருக்கு மணி நேரத்துல 5 OTP தான். ${m} நிமிஷம் கழிச்சு முயற்சி பண்ணுங்க`, `Only 5 OTPs an hour for a number. Try again in ${m} min`)); return }
    if (ck.why === 'invalid-phone') { err(L('இந்த நம்பர் சரியில்லை', 'This number is not valid')); return }
    const office = String(ck.office || O.office || '').replace(/\D/g, '').slice(-10);
    off();
    const blocked = ck.why === 'blocked';
    O.go(`<section class="screen"><div class="head pad"><button class="back" id="bk" aria-label="Back">←</button></div><div class="body pad"><div class="l2card">
      <h2>${blocked ? L('உங்க account நிறுத்தி வைக்கப்பட்டிருக்கு', 'Your account is on hold') : L('இந்த நம்பர் பதிவு செய்யப்படலை', 'This number is not registered')}</h2>
      <p class="muted">+91 ${esc(phone.slice(0, 5) + ' ' + phone.slice(5))}</p>
      ${blocked ? `${ck.reason ? `<div class="note" id="bwhy">${L('காரணம்: ', 'Reason: ')}${esc(ck.reason)}</div>` : ''}<p>${L('மேலும் தெரிஞ்சுக்க Vellore Call Taxi office-ஐ அழைங்க.', 'Please call the Vellore Call Taxi office.')}</p>`
        : `<p>${L('Vellore Call Taxi office-ஐ தொடர்பு கொள்ளுங்க.', 'Contact the Vellore Call Taxi office.')}</p>`}
      ${office ? `<a class="btn" id="l2call" href="tel:+91${office}">${L('Office-ஐ அழை', 'Call the office')}</a>` : ''}
      ${!blocked && O.joinUrl ? `<a class="btn ghost" id="l2join" href="${O.joinUrl}">${L('புது driver-ஆ சேரணுமா? Apply பண்ணுங்க', 'New driver? Apply to join')}</a>` : ''}
      <button class="linkbtn" id="l2other">${L('வேற நம்பர்', 'Use another number')}</button></div></div></section>`, () => {
      document.getElementById('bk').onclick = document.getElementById('l2other').onclick = () => { phone = ''; phoneScreen(false) };
    });
  }

  /* ---------- 2. OTP ---------- */
  function otpScreen() {
    off(); tries = 0; mark('otp-screen');
    const n6 = cl() ? 6 : 4;
    O.go(`<section class="screen"><div class="head pad"><button class="back" id="bk" aria-label="${L('நம்பர் மாத்த', 'Change number')}">←</button><h2>${L('Verification code போடுங்க', 'Enter verification code')}</h2></div>
     <div class="body pad" style="padding-top:8px"><p class="l2sent muted">${mode === 'wa' ? `<b style="color:#128C4A">WhatsApp</b> · ` : ''}${L('அனுப்பியது', 'Sent to')} <b>${mask(phone)}</b> · <button class="linkbtn" id="ch">${L('மாத்து', 'Edit')}</button></p>
      ${mode === 'wa' ? `<p class="muted" style="margin:0;font-size:14px">${L('WhatsApp-ல வந்த code இங்கே தானா வரும். வரலைன்னா WhatsApp-ல "Copy code" அழுத்தி இங்கே paste பண்ணுங்க.', 'The code from WhatsApp fills in here. If not, tap "Copy code" in WhatsApp and paste it here.')}</p>` : ''}
      <div class="otp" id="l2otp">${[...Array(n6).keys()].map(i => `<input id="o${i}" inputmode="numeric" maxlength="1" autocomplete="one-time-code" aria-label="OTP ${i + 1}">`).join('')}</div>
      <div class="err" id="e"></div>${cl() ? '' : `<div class="note">Demo OTP: 1234</div>`}
      <div class="l2rs" id="rs"></div>${mode === 'wa' ? `<button class="btn ghost" id="l2sms" style="margin-top:6px">${L('WhatsApp இல்லையா? SMS-ல அனுப்பு', 'No WhatsApp? Send by SMS')}</button>` : ''}${O.waOtp ? `<button class="btn ghost" id="l2wa">${L('WhatsApp-ல அனுப்பு', 'Send via WhatsApp')}</button>` : ''}</div></section>`, () => {
      const ins = [...document.querySelectorAll('#l2otp input')];
      box = VCTOTP.bind(ins, n6, code => verify(code), () => err(''));
      document.getElementById('bk').onclick = document.getElementById('ch').onclick = () => { if (window.VCTOTP) VCTOTP.stop(); pend.del(); phoneScreen(false) };
      const wa = document.getElementById('l2wa'); if (wa) wa.onclick = () => O.waOtp(phone);
      const sm = document.getElementById('l2sms'); if (sm) sm.onclick = () => { if (window.VCTOTP) VCTOTP.stop(); submit(phone, false, 'sms') };
      if (mode === 'wa') { const pasteOn = () => { if (document.visibilityState === 'visible' && nat() && nat().clip) nat().clip().then(r => { const c = String(r && r.text || '').match(/\b\d{6}\b/); if (c) fillCode(c[0]) }).catch(() => { }) }; document.addEventListener('visibilitychange', pasteOn); listeners.push({ remove: () => document.removeEventListener('visibilitychange', pasteOn) }) }
      const n = nat();
      if (n && n.addListener) {
        Promise.resolve(n.addListener('code', e => { if (e && e.vid) cl().nativeVid(e.vid); mark('otp-autofilled'); fillCode(e && e.code) })).then(h => listeners.push(h));
        Promise.resolve(n.addListener('instant', e => instant(e && e.idToken))).then(h => listeners.push(h));
        Promise.resolve(n.addListener('failed', e => { err(L('OTP அனுப்ப முடியலை. மறுபடி அனுப்புங்க', 'Could not send the OTP. Please resend')); resendNow = true; startTimer() })).then(h => listeners.push(h));
      }
      startTimer();
      setTimeout(() => ins[0] && ins[0].focus(), 250);
    });
  }
  let box = null;
  function fillCode(c) { const ins = [...document.querySelectorAll('#l2otp input')]; if (c && ins.length && window.VCTOTP) VCTOTP.fill(ins, c) }
  let resendNow = false;   // 1.0.37: the send failed or was throttled → "Resend SMS" at once instead of after 30 s
  function startTimer() {
    clearInterval(timer); let s = resendNow ? 0 : 30; resendNow = false; const rs = document.getElementById('rs'); if (!rs) return;
    const draw = () => {
      if (!document.body.contains(rs)) { clearInterval(timer); return }
      if (s > 0) { rs.innerHTML = `<span class="muted">${L('மறுபடி அனுப்ப', 'Resend in')} ${s}s</span>`; s--; return }
      clearInterval(timer); rs.innerHTML = `<button class="linkbtn" id="rsb">${L('SMS மறுபடி அனுப்பு', 'Resend SMS')}</button>`;
      document.getElementById('rsb').onclick = () => submit(phone, true, mode);
    };
    draw(); timer = setInterval(draw, 1000);
  }
  async function verify(code) {
    if (verifying) return; verifying = true; busy(true);
    try {
      let u = null;
      if (cl() && mode === 'wa') {
        const r = await cl().call('otpVerify', { phone, code });
        if (!r || !r.ok) throw { code: r && (r.why === 'wrong') ? 'auth/invalid-verification-code' : r && r.why === 'too-many' ? 'l2/too-many' : r && (r.why === 'expired' || r.why === 'no-otp') ? 'l2/expired' : 'l2/failed', left: r && r.left };
        u = await cl().customLogin(r.token);
      }
      else if (cl()) u = await cl().verifyOtp(code);
      else if (code !== '1234') throw { code: 'auth/invalid-verification-code' };
      done(u);
    } catch (e) {
      busy(false); verifying = false;
      const c = (e && e.code) || '';
      ev('login_failed', 'verify:' + (c || (e && e.message) || '')); if (c !== 'auth/invalid-verification-code' && c !== 'auth/missing-verification-code') failLog('verify', e, 0);
      if (c === 'auth/invalid-verification-code' || c === 'auth/missing-verification-code') {
        tries++;
        const w = document.getElementById('l2otp'); if (w) { w.classList.remove('l2shake'); void w.offsetWidth; w.classList.add('l2shake') }
        if (box) box.reset();
        if (tries >= LOCK_N) { ls.set('vct-otplock-' + phone, String(Date.now() + LOCK_MS)); off(); phoneScreen(false); err(L('5 தடவை தப்பான OTP. 10 நிமிஷம் கழிச்சு முயற்சி பண்ணுங்க', '5 wrong codes. Try again in 10 minutes')); return }
        err(L(`OTP தவறு. இன்னும் ${LOCK_N - tries} வாய்ப்பு`, `Wrong code. ${LOCK_N - tries} tries left`));
      } else if (c === 'l2/too-many') { ls.set('vct-otplock-' + phone, String(Date.now() + LOCK_MS)); off(); phoneScreen(false); err(L('5 தடவை தப்பான OTP. 10 நிமிஷம் கழிச்சு முயற்சி பண்ணுங்க', '5 wrong codes. Try again in 10 minutes')) }
      else if (c === 'l2/expired') { if (box) box.reset(); err(L('இந்த code காலாவதி ஆயிடுச்சு. மறுபடி அனுப்புங்க', 'This code has expired. Please send again')) }
      else { if (box) box.reset(); err(cl() && !String(c).startsWith('l2/') ? cl().errText(e, O.lang() === 'ta') : L('முடியலை. மறுபடி முயற்சி பண்ணுங்க', 'Could not sign in. Please try again')) }
    }
  }
  async function instant(idToken) {
    if (verifying || !idToken) return; verifying = true; busy(true);
    try { const r = await cl().call('nativeLogin', { idToken }); const u = await cl().customLogin(r.token); mark('otp-autofilled'); done(u) }
    catch (e) { busy(false); verifying = false; err(L('தானா login ஆகலை. SMS-ல வந்த OTP-ஐ போடுங்க', 'Automatic sign-in failed. Enter the OTP from the SMS')) }
  }
  function done(u) {
    mark('verified'); ev('login_success'); ls.del('vct-otplock-' + phone); pend.del();
    const n = nat(); if (n) n.signOut().catch(() => { });   // the page keeps its own session
    off(); verifying = false;
    Promise.resolve(O.done(u, phone)).then(() => mark('home-ready'));
  }

  // opts: app 'customer'|'driver', go(html,bind), lang(), setLang(l), setPhone(p), phone, toast(m), cl() → CL or null,
  //       title [ta,en], sub [ta,en], header html, below(L) / extra(L) html + bind(), office, joinUrl, waOtp(phone) | null, done(user, phone)
  // Wake the server's loginCheck while the person is still picking a number: a cold function took several seconds of
  // the 8 s spinner (owner's 29 Nov recording). An empty phone is answered at once ("invalid-phone"): no OTP, no rate count.
  function warm() { try { const c = cl(); if (c && c.call) c.call('loginCheck', { phone: '', app: O.app }).catch(() => { }) } catch (e) { } }
  // 1.0.34 diagnostic build: send the app's native event log (no SMS text / codes / numbers) to the server when it changed,
  // so a failed sign-in on a driver's phone can be read without a cable. Older apps have no diag(): nothing happens.
  function diagUp() {
    const n = nat(); if (!n || !n.diag) return;
    setTimeout(() => {
      n.diag({}).then(r => {
        const log = String(r && r.log || ''); if (!log) return;
        const k = log.length + ':' + log.slice(-60); if (ls.get('vct-diag-up') === k) return;
        const c = cl(); if (!c || !c.call) return;
        c.call('diagLog', { log, dev: dev(), app: O.app, ver: String(window.VCT_VER || ''), page: 'login' }).then(x => { if (x && x.ok) ls.set('vct-diag-up', k) }).catch(() => { });
      }).catch(() => { });
    }, 2500);
  }
  function start(opts) {
    O = opts; phone = strip(opts.phone || ''); if (!okPhone(phone)) phone = ''; verifying = false; sending = false;
    diagUp();
    const pd = nat() && cl() ? pend.get() : null;
    if (pd) {   // the app was reloaded while an OTP was on its way: straight back to the code screen with the same request
      phone = pd.phone; mode = 'sms'; cl().nativeVid(pd.vid); mark('otp-resumed'); otpScreen();
      if (window.VCTOTP) VCTOTP.last().then(c => {
        if (c) { mark('otp-autofilled'); fillCode(c) }
        else { const consent = VCTOTP.native(); if (consent) consent.then(x => { if (x) { mark('otp-autofilled'); fillCode(x) } }) }   // the SMS may not have come yet
      });
      return;
    }
    pend.del(); warm(); phoneScreen(opts.autoHint !== false)
  }
  return { start, marks: () => ({ ...marks }), mark, native: () => !!nat(), _strip: strip, _mask: mask, stop: off };
})();
