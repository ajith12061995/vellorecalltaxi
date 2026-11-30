// node tests/unit/nearname.test.js — pickup name lookup in core/map.js (30 Nov 2026)
// The Places searchNearby call failed on every request (INVALID_ARGUMENT: Table B types in excludedPrimaryTypes) and was removed;
// the pickup name comes from the geocoder only — what customers always saw.
const fs = require('fs'), assert = require('assert');
const src = fs.readFileSync(__dirname + '/../../core/map.js', 'utf8');
assert.ok(!/searchNearby\s*\(/.test(src), 'no Places searchNearby request left');
assert.ok(!/excludedPrimaryTypes|excludedTypes/.test(src), 'no type filter that Google rejects');
assert.ok(!/gNearName\s*\(/.test(src), 'gNearName is not called');
const g = src.slice(src.indexOf('async function gRevGeo'), src.indexOf('let GSESS'));
assert.ok(/new google\.maps\.Geocoder\(\)\.geocode\(/.test(g), 'gRevGeo still uses the geocoder');
assert.ok(!/\bnear\b/.test(g), 'gRevGeo has no nearby-name branch');
// the geocoder result → name/area/address logic still works (run gRevGeo with a fake Google)
const PLUS = src.match(/const PLUSCODE=.*;/)[0];
const run = new Function('google', 'S', PLUS + g + ';return gRevGeo;');
const fake = { maps: { Geocoder: function () { this.geocode = async () => ({ results: [{ types: ['street_address'], formatted_address: '7XQ8+2C, 4th East Cross Rd, Gandhi Nagar, Katpadi, Vellore, Tamil Nadu 632006, India',
  address_components: [{ long_name: 'Gandhi Nagar', types: ['sublocality_level_1', 'sublocality'] }, { long_name: 'Vellore', types: ['locality'] }] }] }) } } };
(async () => {
  const r = await run(fake, { lang: 'en' })(12.95, 79.13);
  assert.strictEqual(r.en, '4th East Cross Rd', 'plus code dropped, first part is the name');
  assert.strictEqual(r.sub, 'Gandhi Nagar, Vellore');
  assert.ok(r.addr.startsWith('4th East Cross Rd, Gandhi Nagar') && !/7XQ8/.test(r.addr), 'address without the plus code');
  const none = await run({ maps: { Geocoder: function () { this.geocode = async () => ({ results: [] }) } } }, { lang: 'en' })(1, 1);
  assert.strictEqual(none, null, 'no geocoder result → null (OSM fallback runs)');
  console.log('PASS no failing Places request; geocoder name/area/address unchanged');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
