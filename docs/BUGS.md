# Bug log — VCT (Vellore Taxi)

One entry per bug: evidence, root cause (only when proven), fix, the test that keeps it fixed, and the 48-hour check.
Rules (owner, 30 Nov 2026): research first, fix after approval; one item per release; backup branch before every deploy;
"done" only after the daily health report shows 0 new occurrences for 48 hours.

| # | Bug | Status | Release | Test |
|---|---|---|---|---|
| 1 | Pickup name lookup rejected by Google (`revGeo google-places: INVALID_ARGUMENT`) | Fixed, 48 h watch until 2 Dec 15:10 | v162 | `tests/unit/nearname.test.js` |
| 2 | Website login: reCAPTCHA errors, endless spinner | Measuring (v163); fixes planned v164, v165 | v163 → v165 | `tests/e2e/runlogin3.py` |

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
