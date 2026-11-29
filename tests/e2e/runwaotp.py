# WhatsApp OTP (owner 29 Nov, "like Maya Call Taxi"): our own code on WhatsApp first, SMS as the fallback.
#  - number picked → server sends the code on WhatsApp (no Firebase SMS) → "WhatsApp · Sent to 99XXXXXX21"
#  - the code arrives (native clipboard after "Copy code", or typed) → server checks it → signed in
#  - wrong code: tries left; "No WhatsApp? Send by SMS" → the Firebase SMS path
#  - WhatsApp OTP switched off on the server → straight to SMS, as before
import asyncio
from playwright.async_api import async_playwright
B='http://localhost:8765/tests/e2e/out/'
res=[]
def check(n,c,i=''):res.append(bool(c));print(('PASS ' if c else 'FAIL ')+n,i)
STUB="""(ph)=>{localStorage.removeItem('vct-otp-pend');window.NAT={hints:0,sends:[],ls:{},clip:''};window.Capacitor={isNativePlatform:()=>true,isPluginAvailable:n=>n==='VctAuth',Plugins:{VctAuth:{
  hint:()=>{NAT.hints++;return Promise.resolve({phone:ph})},send:o=>{NAT.sends.push(o);return Promise.resolve({vid:'vid-'+o.phone})},
  addListener:(e,cb)=>{NAT.ls[e]=cb;return Promise.resolve({remove:()=>{}})},clip:()=>Promise.resolve({text:NAT.clip}),
  signOut:()=>Promise.resolve(),appCheck:()=>Promise.reject('x')}}}}"""
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch();ctx=await b.new_context(viewport={'width':1900,'height':880})
        pg=await ctx.new_page();errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto(B+'harness_x.html');await pg.wait_for_timeout(2500)
        C=pg.frame_locator('#c');cf=pg.frame(url=B+'c2.html');D=pg.frame_locator('#d');df=pg.frame(url=B+'d2.html')
        # WhatsApp OTP is off in the live code (WA_OTP=false) until Meta allows the template: off → straight to SMS, no WhatsApp call
        await pg.evaluate("window.MOCK_WA=true;window.WAOTP=[]");await cf.evaluate(STUB,'+919999900029');await cf.evaluate("S.lang='en';login()");await pg.wait_for_timeout(1500)
        check('switch off: no WhatsApp call, SMS sent',len(await pg.evaluate("window.WAOTP||[]"))==0 and await cf.evaluate("NAT.sends.length")==1)
        await cf.evaluate("CL.logout();S.logged=false;save()")
        await cf.evaluate("window.VCT_WA_OTP=true");await df.evaluate("window.VCT_WA_OTP=true")
        await cf.evaluate(STUB,'+919999900021');await cf.evaluate("S.lang='en';login()");await pg.wait_for_timeout(1500)
        w=await pg.evaluate("window.WAOTP||[]");t=' '.join((await C.locator('body').inner_text()).split())
        check('number picked → code sent on WhatsApp, no SMS',len(w)==1 and w[0]['phone']=='9999900021' and w[0]['app']=='customer' and await cf.evaluate("NAT.sends.length")==0,w)
        check('"WhatsApp · Sent to 99XXXXXX21", copy-code hint, SMS button','WhatsApp · Sent to 99XXXXXX21' in t and 'Copy code' in t and await C.locator('#l2sms').count()==1,t[:250])
        for j,d in enumerate('111111'):await C.locator(f'#o{j}').fill(d)
        await pg.wait_for_timeout(800)
        check('wrong code checked on the server: "4 tries left"','4 tries left' in await C.locator('#e').inner_text())
        # back from WhatsApp after "Copy code": the code is read and signs in
        await cf.evaluate("NAT.clip='654321';Object.defineProperty(document,'visibilityState',{value:'visible',configurable:true});document.dispatchEvent(new Event('visibilitychange'))");await pg.wait_for_timeout(2000)
        u=await pg.evaluate("MOCK.store.get('users/u9999900021')")
        check('copied code filled in on return → signed in, user made',await cf.evaluate("S.logged===true") and u and u.get('phone')=='+919999900021',u)
        # SMS fallback
        await cf.evaluate("CL.logout();S.logged=false;S.phone='';save()");await cf.evaluate(STUB,'+919999900022');await cf.evaluate("login()");await pg.wait_for_timeout(1200)
        await C.locator('#l2sms').click();await pg.wait_for_timeout(1200)
        t=' '.join((await C.locator('body').inner_text()).split())
        check('"No WhatsApp? Send by SMS" → SMS OTP sent, screen without the WhatsApp mark',await cf.evaluate("NAT.sends.length")==1 and 'Sent to 99XXXXXX22' in t and 'WhatsApp ·' not in t,t[:200])
        await cf.evaluate("NAT.ls.code({code:'123456',vid:'vid-9999900022'})");await pg.wait_for_timeout(2000)
        check('SMS code → signed in',await cf.evaluate("S.logged===true&&CUID==='u9999900022'"))
        # WhatsApp OTP off on the server → SMS as before
        await pg.evaluate("window.MOCK_WA=false");await cf.evaluate("CL.logout();S.logged=false;save()");await cf.evaluate(STUB,'+919999900023');await cf.evaluate("login()");await pg.wait_for_timeout(1200)
        check('WhatsApp OTP off → SMS sent straight away',await cf.evaluate("NAT.sends.length")==1 and await C.locator('#l2sms').count()==0)
        # driver app: unknown number refused by the WhatsApp step too (no message sent)
        await pg.evaluate("window.MOCK_WA=true;window.OTPS={}");await df.evaluate(STUB,'+919999900078');await df.evaluate("S.lang='en';login()");await pg.wait_for_timeout(1200)
        check('driver app, unknown number: "not registered", no WhatsApp code made','This number is not registered' in await D.locator('body').inner_text() and not await pg.evaluate("!!(window.OTPS||{})['9999900078']"))
        await df.evaluate(STUB,'+919999900002');await df.evaluate("login()");await pg.wait_for_timeout(1200)
        for j,d in enumerate('654321'):await D.locator(f'#o{j}').fill(d)
        await pg.wait_for_timeout(3000)
        check('driver: WhatsApp code typed → home','Hi! Good' in await D.locator('body').inner_text())
        check('no page errors',not errs,errs[:3])
        await b.close()
    print('RESULT',('PASS' if all(res) else 'FAIL'),f'{sum(res)}/{len(res)}')
asyncio.run(main())
