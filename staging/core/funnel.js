/* VCT core · booking funnel: counts how far a visit to the customer app gets (opened → home → saw a fare → pressed Book →
   booked → driver found → trip done), so the owner can see in Office → Reports where people stop.
   No name, phone or login id is stored: only the step, a random id that lasts for this visit, and where the visit came from.
   v163 (30 Nov 2026): login steps (login_screen_shown → otp_requested → otp_sent → login_success, login_failed + reason,
   otp_slow, otp_challenge) and the kind of browser (br: fb / ig / wa / chrome / safari / webview / app / other), to get a
   real "login success %" for in-app browsers against Chrome. */
(function () {
  var STEPS = ['open', 'home', 'fare', 'login', 'book', 'booked', 'driver', 'done', 'nodriver',
    'login_screen_shown', 'otp_requested', 'otp_sent', 'otp_slow', 'otp_challenge', 'login_success', 'login_failed'];
  function brType() {
    var u = navigator.userAgent || '';
    try { if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) return 'app'; } catch (e) {}
    if (/Instagram/i.test(u)) return 'ig';
    if (/FBAN|FBAV|FB_IAB|FBIOS/i.test(u)) return 'fb';
    if (/WhatsApp/i.test(u)) return 'wa';
    if (/; wv\)/.test(u)) return 'webview';
    if (/CriOS|Chrome\//.test(u) && !/Edg|OPR|SamsungBrowser/.test(u)) return 'chrome';
    if (/Safari\//.test(u) && /iPhone|iPad|Macintosh/.test(u)) return 'safari';
    return 'other';
  }
  var br = brType(), fails = 0;
  var seen = {}, sid = '', src = 'direct';
  try {
    sid = sessionStorage.getItem('vct_fsid') || '';
    if (!sid) { sid = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); sessionStorage.setItem('vct_fsid', sid); }
    var s0 = sessionStorage.getItem('vct_fsrc');
    if (!s0) {
      var q = new URLSearchParams(location.search), r = '';
      try { r = document.referrer ? new URL(document.referrer).hostname : ''; } catch (e) {}
      s0 = q.get('utm_source') || (q.get('fbclid') ? 'facebook' : q.get('gclid') ? 'google' : '') ||
        (/facebook|fb\.|instagram/.test(r) ? 'facebook' : /google\./.test(r) ? 'google' : /whatsapp|wa\.me/.test(r) ? 'whatsapp' : r && r.indexOf('velloretaxi') < 0 ? 'other' : '') ||
        (/FBAN|FBAV|Instagram/.test(navigator.userAgent) ? 'facebook' : 'direct');
      s0 = String(s0).toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 20) || 'direct';
      sessionStorage.setItem('vct_fsrc', s0);
    }
    src = s0;
    (sessionStorage.getItem('vct_fseen') || '').split(',').forEach(function (k) { if (k) seen[k] = 1; });
  } catch (e) { sid = sid || Math.random().toString(36).slice(2, 12); }
  window.VCTF = function (step, why) {
    try {
      if (STEPS.indexOf(step) < 0) return;
      if (step === 'login_failed') { if (++fails > 5) return; }   // each failure counts (with its reason), at most 5 a visit
      else { if (seen[step]) return; seen[step] = 1; try { sessionStorage.setItem('vct_fseen', Object.keys(seen).join(',')); } catch (e) {} }
      var row = { app: 'customer', v: String(window.VCT_V || ''), step: step, sid: sid, src: src, br: br, at: Date.now() };
      if (why) row.why = String(why).replace(/[^A-Za-z0-9_\/.:-]/g, '').slice(0, 60);
      Promise.resolve(window.CLOUD_READY).then(function (c) {
        if (!c || !c.fs) return;
        if (c.fs.serverTimestamp) row.ts = c.fs.serverTimestamp();   // the server's own time (the phone clock in `at` can be wrong)
        return c.fs.addDoc(c.fs.collection(c.db, 'events'), row);
      }).catch(function () {});
    } catch (e) {}
  };
  window.VCTF.steps = STEPS; window.VCTF.br = br;
  window.VCTF('open');
})();
