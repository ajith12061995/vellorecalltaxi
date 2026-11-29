#!/usr/bin/env python3
"""WhatsApp OTP for the 2-tap login (owner 29 Nov). Run in Google Cloud Shell; the token stays in Secret Manager.
    python3 tools/wa-otp-template.py            # status of vct_otp (and whether OTP is switched on)
    python3 tools/wa-otp-template.py --submit   # submit the vct_otp authentication template to Meta (safe to repeat)
    python3 tools/wa-otp-template.py --on       # switch WhatsApp OTP on (only once Meta shows APPROVED)
    python3 tools/wa-otp-template.py --off      # back to SMS only
vct_otp: Meta's fixed text "<code> is your verification code. For your security, do not share this code.",
"expires in 5 minutes", and a "Copy code" button. Nothing is deleted."""
import json, subprocess, sys, os, urllib.request, urllib.error
WABA = os.environ.get('WABA', '29068467292795781'); PROJECT = 'vellore-taxi23'; GRAPH = 'https://graph.facebook.com/v21.0'
def sh(*a): return subprocess.run(a, capture_output=True, text=True).stdout.strip()
def http(url, data=None, token=None, method=None):
    req = urllib.request.Request(url, data=json.dumps(data).encode() if data is not None else None, method=method,
                                 headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=30) as r: return json.loads(r.read() or b'{}')
    except urllib.error.HTTPError as e:
        try: return json.loads(e.read())
        except Exception: return {'error': {'message': str(e)}}
def main():
    meta = sh('gcloud', 'secrets', 'versions', 'access', 'latest', '--secret=WA_TOKEN', '--project', PROJECT)
    if not meta.startswith('EA'): sys.exit('WA_TOKEN not readable here')
    g = sh('gcloud', 'auth', 'print-access-token')
    fs = f'https://firestore.googleapis.com/v1/projects/{PROJECT}/databases/(default)/documents/waConfig/main'
    # the account that has the 93446 40416 number (the id in Business Suite can be a different object), as wa-templates.py
    global WABA
    cands = [WABA]
    dbg = http(f'{GRAPH}/debug_token?input_token={meta}', None, meta).get('data', {})
    for gs in dbg.get('granular_scopes', []) or []:
        if gs.get('scope') in ('whatsapp_business_management', 'whatsapp_business_messaging'):
            cands += [t for t in gs.get('target_ids', []) or [] if t not in cands]
    for c in cands:
        nums = http(f'{GRAPH}/{c}/phone_numbers?fields=display_phone_number', None, meta)
        if any('93446' in (n.get('display_phone_number') or '') for n in nums.get('data', [])): WABA = c; break
    print('ACCOUNT', WABA, 'of', cands)
    arg = sys.argv[1] if len(sys.argv) > 1 else ''
    if arg == '--submit':
        body = {'name': 'vct_otp', 'language': 'en', 'category': 'AUTHENTICATION', 'components': [
            {'type': 'BODY', 'add_security_recommendation': True}, {'type': 'FOOTER', 'code_expiration_minutes': 5},
            {'type': 'BUTTONS', 'buttons': [{'type': 'OTP', 'otp_type': 'COPY_CODE', 'text': 'Copy code'}]}]}
        r = http(f'{GRAPH}/{WABA}/message_templates', body, meta)
        print('SUBMIT', json.dumps({k: r.get(k) for k in ('id', 'status', 'category')}) if 'error' not in r else 'ERROR ' + str(r['error'].get('error_user_msg') or r['error'].get('message')))
    if arg in ('--on', '--off'):
        on = arg == '--on'
        r = http(fs + '?updateMask.fieldPaths=otp', {'fields': {'otp': {'booleanValue': on}}}, g, 'PATCH')
        print('OTP', 'ON' if on else 'OFF', 'saved' if 'name' in r else 'ERROR ' + json.dumps(r)[:300])
    t = http(f'{GRAPH}/{WABA}/message_templates?name=vct_otp&fields=name,status,language,category,rejected_reason', None, meta)
    for x in t.get('data', []): print('TEMPLATE', x.get('name'), x.get('language'), x.get('category'), x.get('status'), x.get('rejected_reason') or '')
    if not t.get('data'): print('TEMPLATE vct_otp not found' if 'error' not in t else 'ERROR ' + str(t['error'].get('message')))
    c = http(fs, None, g).get('fields', {})
    print('CONFIG on=%s otp=%s phoneId=%s' % (c.get('on', {}).get('booleanValue'), c.get('otp', {}).get('booleanValue'), 'set' if c.get('phoneId') else 'missing'))
    print('DONE')
main()
