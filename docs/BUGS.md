# Bug log — VCT (Vellore Taxi)

One entry per bug: evidence, root cause (only when proven), fix, the test that keeps it fixed, and the 48-hour check.
Rules (owner, 30 Nov 2026): research first, fix after approval; one item per release; backup branch before every deploy;
"done" only after the daily health report shows 0 new occurrences for 48 hours.

| # | Bug | Status | Release | Test |
|---|---|---|---|---|
| 1 | Pickup name lookup rejected by Google (`revGeo google-places: INVALID_ARGUMENT`) | Fixed, 48 h watch until 2 Dec 15:10 | v162 | `tests/unit/nearname.test.js` |
| 2 | Website login: reCAPTCHA errors, endless spinner | v163 LIVE 30 Nov 17:32 (measuring); fixes planned v164, v165 | v163 → v165 | `tests/e2e/runlogin3.py` |

## 1. Pickup name lookup — `revGeo google-places: INVALID_ARGUMENT` (FIXED in v162, 30 Nov 2026 15:10 IST)
- Evidence: 165 rows in `errors` over 7 days, 12 users, customer app v102–v161.
- Root cause (confirmed on the live site): `Place.searchNearby` was sent `excludedPrimaryTypes: ['locality','sublocality','route','political']`.
  These are "Table B" place types, which Nearby Search does not accept as a filter, so Google rejected every request.
  The app fell back to the geocoder address, so bookings were never blocked.
- Fix: the lookup was removed (with the filter corrected it returned ATMs, people's names, counters). Pickup name = geocoder address, as before.
- Rollback: branch `backup-pre-v162`.
- 48 h check: daily health report must show 0 of this message with v ≥ 162.

## 2. Website login — reCAPTCHA (OPEN)
Applies to the website only. The Play Store apps use native 2-tap login (no reCAPTCHA) since v154.

### Evidence (23–30 Nov 2026, `errors`): 30 rows, about 9 devices
- `reCAPTCHA has already been rendered in this element` ×24 (customer website v103–v161; Facebook / Instagram in-app browsers, Android Chrome, iPhone Safari, Windows Chrome).
- `Cannot read property 'style' of null` ×6 — one OnePlus 8 Pro (WebView Chrome 90); none since 28 Nov (native login).
- Office `reCAPTCHA Timeout` ×1.
- Funnel 7 days: in-app browsers 26 login screens → 4 pressed Book (15%); direct 29 → 15 (52%).
- Checked and fine: Auth authorised domains; App Check not enforced (Monitoring).

### What is proven (30 Nov, real Firebase SDK on the live domain, invalid number, no SMS)
- RACE (confirmed): App Check's reCAPTCHA (Enterprise) and the phone-login reCAPTCHA loading at the same time → the first
  `RecaptchaVerifier.render()` fails with `auth/internal-error` (3 of 19 clean runs; every time with the App Check script delayed 4 s).
  The app recovers with a fresh verifier.
- Google's picture puzzle can open during Send OTP; the app showed only a spinner with no message.
- NOT reproduced: `already rendered in this element`. Root cause unknown.

### Plan (owner approved 30 Nov 15:50)
- v163 — measurement + UX only, no change to the sign-in steps:
  funnel rows `login_screen_shown`, `otp_requested`, `otp_sent`, `otp_slow`, `otp_challenge`, `login_success`, `login_failed` (+reason) with browser kind `br`;
  failed send/verify written to `errors` (stage, code, browser, puzzle flag, seconds, stack); help card when the puzzle is open or
  Send OTP takes > 10 s (Play Store / Open in Chrome / Try again); app banner on the login screen inside in-app browsers.
  Needs the `events` security rule published first (new steps + `br`, `why`).
- v164 — fix the race: start the phone-login verifier only after App Check has finished starting (or a safe timeout).
  Regression test: App Check delayed 4 s must pass 20/20.
- v165 — `already rendered` fix, only after v163 data shows where it happens.
- After v164: separate dev Firebase project (vellore-taxi-dev) so tests never touch live or trigger Google puzzles.
- After v163: before/after login conversion for 7 days, in-app against Chrome.

### v163 deploy record (30 Nov 2026)
- Rules published 17:2x IST from the Firebase console (Cloud Shell sign-in failed). Live rules sha256 prefix adc8f565309e0f19
  (was 076cedd51ee16792). Rollback: paste `firestore.rules` from branch `backup-pre-v163` and Publish.
- sid check: v162 and v163 make sid the same way (8 random base-36 chars + last 4 of Date.now in base 36; fallback 10 random
  base-36 chars). 1,000 of each: 0 rejected. 20,000,000 fallback ids: 28 matched the mobile-number pattern → the pattern check
  on sid was dropped before publishing (kept on why and src).
- Site v163 live 17:32 IST (main 6bfa00e). Backup branch `backup-pre-v163` = 80c83ac (v162).
- Live checks 17:33–17:35: real v163 code wrote login_screen_shown, otp_requested, otp_challenge (br=chrome, server ts);
  a v162-shape row (no br, no ts) accepted; anonymous client: v163 rows accepted, bad browser / made-up time / app=driver
  rejected, read denied; login step without ts rejected; `why` holding a mobile number rejected; a forced send failure
  (code auth/vct-verify-test, this tab only) showed the error to the user, cleared the spinner, wrote login_failed and an
  `errors` row that Office → Settings → errors shows correctly.
- DEFECT found live: on a phone-size screen Google's picture puzzle (392×572 on a 532×586 view) covers our help card while it
  is open; the card is seen only after the puzzle is closed. Events still record otp_challenge. Not fixed yet (owner decides).
- Driver app: core/funnel.js is not on the driver page, so driver login steps write no `events` rows (only the in-memory
  VCTLOGIN.marks() and the Android diag log in diag/{device}).

### v164 deploy record (30 Nov 2026, ~18:15 IST) — puzzle UX
- main 53ba2d7, backup branch `backup-pre-v164` = 852ce82 (v163). Rules unchanged.
- Live check (real Google puzzle on this computer, test number, no SMS): puzzle open → no card, no hint (586 px screen, no room);
  click outside → puzzle closed → "படச் சோதனை முடியலை" card within 0.7 s.

### Owner phone test 30 Nov 17:48–17:54 (v163) — events (all br correct, none of otp_challenge / otp_slow / login_failed)
- 17:48 customer Play app (br=app): requested 17:49:02 → sent 17:49:08 → success 17:49:26
- 17:50 WhatsApp link → Chrome (br=chrome): requested 17:50:37 → sent 17:50:45 → success 17:51:36
- 17:53 Facebook browser (br=fb, src=facebook): requested 17:53:23 → sent 17:53:27 → success 17:54:21
- Owner saw 2 OTP SMS (different codes) at 17:49. Identity Toolkit metrics 17:12–18:12: SendVerificationCode 4, SignInWithPhoneNumber 4
  = exactly the 4 logins (3 above + driver app 17:54). No second send within that hour. Not explained yet (needs SMS times with seconds).
  `otp_requested` is counted once a visit, so a repeat tap in one visit would not show in events — it would show in the API count.

### WebOTP research (owner question, 30 Nov)
- Firebase phone-auth SMS text cannot be changed (only its language), so "@velloretaxi.app #123456" cannot be added.
- WebOTP needs our own OTP: server makes and checks the code (waOtpSend/otpVerify + custom token already exist for WhatsApp),
  SMS through an Indian provider with DLT registration (entity ~₹5,900 one-time, header + template approval; ~₹0.15–0.25 per SMS).

## Bug #3 — ON drivers shown "Paused" after 3 h (owner, 4 Dec 2026)
- Symptom: driver switched ON, Office later showed "இடைநிறுத்தம் / Paused"; the driver's phone still said Online; the floating pop-out vanished after 2–3 h.
- Cause: (a) server driver watch switched a driver OFF (autoOff) after 3 h without a phone signal — by design since Nov; (b) the real root: Android (Realme/Oppo/Vivo) kills the driver app in the background when battery/auto-start setup is not done. 4 Dec stats: ஆனந்தன் (setup done) 228/228 min signal; Aravind 4/182, Vimal 16/178, Gunasekaran 44/296 (no setup). After Gunasekaran's setup on 5 Dec: 312/450.
- Owner rule (4 Dec 19:42): a driver who switches ON stays ON until he switches OFF himself or the office does — hours or days.
- Fix v165 (deployed 6 Dec 11:38 IST, owner OK 4 Dec 19:52): 3 h silence no longer switches a driver off; owner alert once per silent spell (watch.silentAt); a phone that says it is switching off is still set OFF. Office wording: silent ON driver "ON · signal இல்ல"; "Paused" → "Phone off-ஆல OFF". 34 lines in 3 files; no app, login, money, dispatch or rules change.
- Tests: functions 95/95 (local + Cloud Shell), e2e 101/101 (runstart flaky only under parallel load, 3/3 alone), CI pass (run 47530486825).
- Deploy: website = push 776a046 to main; functions:housekeeping only, from Cloud Shell (manual commands; tools/cloudshell-functions.sh not used because its step 3 submits WhatsApp templates). Backup: backup-pre-v165 = fab84fe. Rollback: push fab84fe to main and redeploy functions:housekeeping from it.
- Known limit: a phone that kills the app still misses rides; the real fix (one-tap battery Allow, wake push) is driver app 1.0.38 after 8 Dec.
- Version note: the reCAPTCHA race fix (old "v165", commit f511b15) is kept on branch v165-race-fix and will ship as v166+.
- Found while testing: tests/run_all.sh line 9 has "; do" in the middle of the list, so runfav rungrow rungps runcoupon runpay runlogin2 runlogin3 runwaotp never run from it (they passed when run separately). Not fixed yet.
- Done = 48 h with no wrong OFF (check 8 Dec 11:40).
- **DONE — checked 8 Dec 2026 12:50 (49 h after deploy), read-only in Office:** no driver has an `autoOff` later than 6 Dec 02:04 (deploy was 6 Dec 11:38), so the server switched nobody OFF; three drivers silent for 15 h, 22 h and 472 h are still ON (the rule held). Errors since deploy: 2, both the known `revGeo` network timeouts (customer app, 6 Dec 13:50). Not checked: the owner alert push (`watch/` is not readable from Office).
