# v163 (30 Nov 2026): login measurement + "never an endless spinner" on the website login.
# - funnel rows: login_screen_shown, otp_requested, otp_sent, login_failed (+reason), login_success, otp_slow, otp_challenge, each with the browser kind (br)
# - Send OTP waiting > 10 s (test: 1.2 s) → help card with "Try again"
# - v164: Google's picture puzzle open → never covered: only a small hint in free space; closed/expired without the OTP → card at once;
#   failed send → Chrome / app / Try again under the error line
# - inside the Facebook browser: the app banner on the login screen, "Open in Chrome" + Play Store buttons on the help card
# - a failed send is written to `errors` with stage, code, browser kind, puzzle flag
# The sign-in steps themselves are unchanged (runlogin2 covers them).
import asyncio
from playwright.async_api import async_playwright
B='http://localhost:8765/tests/e2e/out/'
res=[]
def check(n,c,i=''):res.append(bool(c));print(('PASS ' if c else 'FAIL ')+n,i)
EV="(()=>[...MOCK.store.entries()].filter(([k])=>k.startsWith('events/')).map(([k,v])=>v))()"
ER="(()=>[...MOCK.store.entries()].filter(([k])=>k.startsWith('errors/')).map(([k,v])=>v))()"
FB_UA='Mozilla/5.0 (Linux; Android 13; SM-A135F Build/TP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 [FBAN/FB4A;FBAV/440.0.0.31.105;]'
HANG="window.VCT_SLOW_MS=1200;window.__o=window.__o||CL.sendOtp.bind(CL);CL.sendOtp=p=>new Promise((ok,no)=>{window.__ok=()=>ok(window.__o(p));window.__no=e=>no(e)});0"
async def to_login(pg,C):
    await C.locator('#go').click();await pg.wait_for_timeout(500)
    if not await C.locator('#ph').count() and await C.locator('.nav button[data-tab="me"]').count():await C.locator('.nav button[data-tab="me"]').click();await pg.wait_for_timeout(400)
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch()
        # ---------- 1. ordinary Chrome ----------
        ctx=await b.new_context(viewport={'width':1900,'height':880})
        pg=await ctx.new_page();errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto(B+'harness_x.html');await pg.wait_for_timeout(2500)
        await pg.evaluate("MOCK.store.set('config/app',{comm:0,minbal:100,office:'7200730416'})")
        C=pg.frame_locator('#c');cf=pg.frame(url=B+'c2.html')
        await to_login(pg,C)
        e=await pg.evaluate(EV);st=[x['step'] for x in e]
        check('login screen → login_screen_shown row',st.count('login_screen_shown')==1,st)
        check('every row carries the browser kind (chrome here)',all(x.get('br')=='chrome' for x in e),[x.get('br') for x in e])
        check('no app banner slot on the login screen outside an in-app browser',await C.locator('#appget').count()==0)
        await cf.evaluate(HANG)
        await C.locator('#ph').fill('9999900001');await C.locator('#go').click();await pg.wait_for_timeout(600)
        check('first 10 s (test 1.2 s): spinner only, no help card',await C.locator('#l2over').count()==1 and await C.locator('.l2help').count()==0)
        await pg.wait_for_timeout(1500)
        t=await C.locator('.l2help').inner_text() if await C.locator('.l2help').count() else ''
        check('after that: help card "taking long" with Try again — never an endless spinner','taking long' in t and await C.locator('#l2again').count()==1,t)
        check('Chrome, Play Store off: no Open-in-Chrome / Play buttons',await C.locator('#l2chrome').count()==0 and await C.locator('#l2play').count()==0)
        st=[x['step'] for x in await pg.evaluate(EV)]
        check('otp_requested + otp_slow recorded, otp_sent not yet',st.count('otp_requested')==1 and st.count('otp_slow')==1 and 'otp_sent' not in st,st)
        await cf.evaluate("__ok()");await pg.wait_for_timeout(700)
        check('send finishes → OTP screen, help card and spinner gone',await C.locator('#o0').count()==1 and await C.locator('#l2over').count()==0 and await C.locator('.l2help').count()==0)
        st=[x['step'] for x in await pg.evaluate(EV)]
        check('otp_sent recorded',st.count('otp_sent')==1,st)
        for i,d in enumerate('111111'):await C.locator(f'#o{i}').fill(d)
        await pg.wait_for_timeout(900)
        e=await pg.evaluate(EV);f=[x for x in e if x['step']=='login_failed']
        check('wrong code → login_failed with reason verify:auth/invalid-verification-code',len(f)==1 and f[0].get('why')=='verify:auth/invalid-verification-code',f)
        for i,d in enumerate('123456'):await C.locator(f'#o{i}').fill(d)
        await pg.wait_for_timeout(1200)
        e=await pg.evaluate(EV);st=[x['step'] for x in e]
        check('right code → login_success',st.count('login_success')==1,st)
        check('no phone number in any row',not any('9999900001' in str(x) for x in e))
        check('a wrong code is not written to errors (only real failures)',not any(str(x.get('msg','')).startswith('login ') for x in await pg.evaluate(ER)))
        check('no page errors (Chrome)',not errs,errs[:2])
        await ctx.close()
        # ---------- 2. inside the Facebook app's browser ----------
        ctx=await b.new_context(viewport={'width':1900,'height':880},user_agent=FB_UA)
        pg=await ctx.new_page();errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto(B+'harness_x.html');await pg.wait_for_timeout(2500)
        await pg.evaluate("MOCK.store.set('config/app',{comm:0,minbal:100,office:'7200730416'})")
        C=pg.frame_locator('#c');cf=pg.frame(url=B+'c2.html')
        await to_login(pg,C)
        check('Facebook browser: app banner on the login screen, with Open in Chrome',await C.locator('#appget .agcard').count()==1 and await C.locator('#appget #agGo').count()==1)
        check('banner does not block the login: number box and Get OTP usable',await C.locator('#ph').is_visible() and await C.locator('#go').count()==1)
        e=await pg.evaluate(EV)
        check('rows say br = fb',e and all(x.get('br')=='fb' for x in e),[x.get('br') for x in e])
        await cf.evaluate("APPGET.setPlay({on:true,cust:'https://play.google.com/store/apps/details?id=app.velloretaxi'})")
        await cf.evaluate(HANG);await cf.evaluate("window.VCT_CHX_MS=600")
        await C.locator('#ph').fill('9999900002');await C.locator('#go').click();await pg.wait_for_timeout(300)
        # Google's picture puzzle, phone size: fills almost the whole screen (seen live 30 Nov: 392x572 on a 532x586 view)
        PZ="([t,h])=>{const o=document.getElementById('fakech');if(o)o.remove();const d=document.createElement('div');d.id='fakech';d.style.cssText='position:fixed;top:'+t+'px;left:20px;z-index:2000000000';d.innerHTML='<div><iframe src=\"about:blank#/bframe\" style=\"width:392px;height:'+h+'px;border:0;display:block\"></iframe></div>';document.body.appendChild(d)}"
        vh=await cf.evaluate("innerHeight")
        await cf.evaluate(PZ,[1,vh-12]);await pg.wait_for_timeout(900)
        check('puzzle open: our card is NOT shown (it would sit behind the puzzle)',await C.locator('.l2help').count()==0)
        check('puzzle filling the screen: no hint either (no free room, nothing put over the puzzle)',await C.locator('#l2hint').count()==0)
        st=[x['step'] for x in await pg.evaluate(EV)]
        check('otp_challenge recorded',st.count('otp_challenge')==1,st)
        await cf.evaluate(PZ,[120,400]);await pg.wait_for_timeout(900)
        hr=await cf.evaluate("(()=>{const h=document.getElementById('l2hint');if(!h)return null;const a=h.getBoundingClientRect(),b=document.querySelector('#fakech iframe').getBoundingClientRect();return {txt:h.textContent,pe:getComputedStyle(h).pointerEvents,overlap:!(a.bottom<=b.top||a.top>=b.bottom||a.right<=b.left||a.left>=b.right)}})()")
        check('puzzle with room around it: small hint shown, not overlapping the puzzle, takes no taps',hr and 'image check' in hr['txt'] and hr['overlap']==False and hr['pe']=='none',hr)
        check('still no card while the puzzle is open',await C.locator('.l2help').count()==0)
        await cf.evaluate("document.getElementById('fakech').remove()");await pg.wait_for_timeout(1400)
        t=await C.locator('.l2help').inner_text() if await C.locator('.l2help').count() else ''
        check('puzzle closed/expired, OTP not sent → our card at once: "did not finish"','did not finish' in t and await C.locator('#l2hint').count()==0,t)
        hc=await C.locator('#l2chrome').get_attribute('href') if await C.locator('#l2chrome').count() else ''
        hp=await C.locator('#l2play').get_attribute('href') if await C.locator('#l2play').count() else ''
        check('card: Open in Chrome (intent link) + Play Store + Try again',str(hc).startswith('intent://') and 'package=com.android.chrome' in str(hc) and str(hp).startswith('https://play.google.com/') and await C.locator('#l2again').count()==1,[hc[:40],hp])
        await cf.evaluate(PZ,[120,400]);await pg.wait_for_timeout(900)
        check('puzzle opens again → card goes away, hint back',await C.locator('.l2help').count()==0 and await C.locator('#l2hint').count()==1)
        st=[x['step'] for x in await pg.evaluate(EV)]
        check('otp_challenge still counted once a visit',st.count('otp_challenge')==1,st)
        await cf.evaluate("document.getElementById('fakech').remove()");await pg.wait_for_timeout(1400)
        await cf.evaluate("__no({code:'auth/internal-error',message:'x',stack:'Error: x\\n at a\\n at b'})");await pg.wait_for_timeout(900)
        check('send fails → spinner and card gone, an error line is shown',await C.locator('#l2over').count()==0 and len((await C.locator('#e').inner_text()).strip())>0)
        fh=await C.locator('#l2fh').inner_text() if await C.locator('#l2fh').count() else ''
        check('failed send: Chrome + app + Try again under the error line',await C.locator('#l2fh a[href^="intent://"]').count()==1 and await C.locator('#l2fh a[href^="https://play.google.com/"]').count()==1 and await C.locator('#l2fagain').count()==1,fh)
        check('no hint or card left behind after the failure',await C.locator('#l2hint').count()==0 and await C.locator('.l2help').count()==0)
        e=await pg.evaluate(EV);f=[x for x in e if x['step']=='login_failed']
        check('login_failed with reason send:auth/internal-error',len(f)==1 and f[0].get('why')=='send:auth/internal-error' and f[0].get('br')=='fb',f)
        er=[x for x in await pg.evaluate(ER) if str(x.get('msg','')).startswith('login send: auth/internal-error')]
        check('failed send written to errors: stage, code, browser kind, puzzle flag, stack',len(er)==1 and 'br=fb' in er[0]['msg'] and 'challenge=0' in er[0]['msg'] and ' at a' in er[0]['msg'],er)
        check('no page errors (Facebook browser)',not errs,errs[:2])
        await b.close()
    print('RESULT','PASS' if all(res) else 'FAIL',f'{sum(res)}/{len(res)}')
asyncio.run(main())
