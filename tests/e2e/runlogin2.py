# 2-tap login (owner 28 Nov, "Rapido level") in the Play Store apps — the native VctAuth plugin is stubbed here
# (its Java is compiled by the android workflow; Google's popup / SMS reading need a real phone, see the checklist).
#  Customer: popup opens by itself → number picked → OTP sent at once → SMS auto-read → home. No taps, no name asked.
#            Name asked once at the first booking. Wrong code: shake, tries left; 5 wrong → 10 min wait. Instant sign-in.
#  Driver:   unregistered → no OTP, call office / apply; blocked → reason; registered → home with greeting;
#            one phone per driver only when config/app.singleDeviceEnabled=true (default off).
import asyncio
from playwright.async_api import async_playwright
B='http://localhost:8765/tests/e2e/out/'
res=[]
def check(n,c,i=''):res.append(bool(c));print(('PASS ' if c else 'FAIL ')+n,i)
STUB="""(ph,mode)=>{localStorage.removeItem('vct-otp-pend');window.NAT={hints:0,sends:[],ls:{},mode};window.Capacitor={isNativePlatform:()=>true,isPluginAvailable:n=>n==='VctAuth',Plugins:{VctAuth:{
  hint:()=>{NAT.hints++;NAT.hintAt=Date.now();return Promise.resolve(NAT.mode==='cancel'?{cancelled:true}:{phone:ph})},
  send:o=>{NAT.sends.push(o);return Promise.resolve(NAT.mode==='instant'?{instant:true}:{vid:'vid-'+o.phone})},
  addListener:(e,cb)=>{NAT.ls[e]=cb;return Promise.resolve({remove:()=>{if(NAT.ls[e]===cb)delete NAT.ls[e]}})},
  signOut:()=>Promise.resolve(),appCheck:()=>Promise.reject('x')}}}}"""
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch();ctx=await b.new_context(viewport={'width':1900,'height':880},geolocation={'latitude':12.955,'longitude':79.139},permissions=['geolocation'])
        pg=await ctx.new_page();errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto(B+'harness_x.html');await pg.wait_for_timeout(2500)
        await pg.evaluate("MOCK.store.set('config/app',{comm:10,minbal:100,fares:{mini:{base:110,per:20}}})")
        C=pg.frame_locator('#c');cf=pg.frame(url=B+'c2.html');D=pg.frame_locator('#d');df=pg.frame(url=B+'d2.html')
        # ---------- customer: 0 taps inside the app
        await cf.evaluate(STUB,'+91 99999 00011');await cf.evaluate("S.lang='en';login()");await pg.wait_for_timeout(1500)
        n=await cf.evaluate("({h:NAT.hints,s:NAT.sends,v:window.NATVID||(parent.NATVID)})")
        lc=await pg.evaluate("window.LCHK||[]")
        check('login screen wakes the server check at once (empty phone: no OTP, no rate count)',any(x['p10']=='' for x in lc),lc[:2])
        check('number popup opened by itself; picked number sent at once (server check first, device id)',n['h']==1 and n['s']==[{'phone':'9999900011','resend':False}] and lc and lc[-1]['p10']=='9999900011' and lc[-1]['app']=='customer' and len(lc[-1]['dev'])==16,(n,lc[-1:]))
        t=' '.join((await C.locator('body').inner_text()).split())
        check('OTP screen: "Enter verification code — Sent to 99XXXXXX11", resend countdown, no Next/Verify button','Enter verification code' in t and 'Sent to 99XXXXXX11' in t and 'Resend in' in t and await C.locator('#go').count()==0,t[:200])
        await cf.evaluate("NAT.ls.code({code:'123456',vid:'vid-9999900011'})");await pg.wait_for_timeout(2500)
        u=await pg.evaluate("MOCK.store.get('users/u9999900011')")
        check('SMS read by the phone → signed in → home; users doc made silently, no name asked',await cf.evaluate("S.logged===true")and u and u.get('phone')=='+919999900011' and 'lastLogin' in u and not u.get('name') and await C.locator('#nm').count()==0,u)
        mk=await cf.evaluate("VCTLOGIN.marks()")
        check('timings recorded: phone screen, popup, OTP sent, auto-filled, verified, home ready',all(k in mk for k in ['phone-screen','popup-asked','otp-sent','otp-autofilled','verified','home-ready']),mk)
        # first booking asks the name once
        await cf.evaluate("S.from='katpadi';S.dest='cmc';S.veh='mini';S.pay='cash';fareScreen()");await pg.wait_for_timeout(1000)
        await C.locator('#bookb').click();await pg.wait_for_timeout(500)
        check('first booking: "Your name?" asked',await C.locator('#nm').count()==1)
        await C.locator('#nm').fill('Priya');await C.locator('#nmok').click();await pg.wait_for_timeout(2500)
        bid=await cf.evaluate("R.id");bk=await pg.evaluate(f"MOCK.store.get('bookings/{bid}')") if bid else None
        check('name saved and the ride booked with it',bk and bk.get('custName')=='Priya' and (await pg.evaluate("MOCK.store.get('users/u9999900011')")).get('name')=='Priya',bk and bk.get('custName'))
        # ---------- popup closed → keypad, auto-send at the 10th digit; wrong codes
        await cf.evaluate("CL.logout();S.logged=false;S.phone='';save()");await cf.evaluate(STUB,'+919999900012');await cf.evaluate("NAT.mode='cancel';login()");await pg.wait_for_timeout(800)
        check('popup closed: keypad, no OTP sent yet',await cf.evaluate("NAT.sends.length")==0 and await C.locator('#ph').count()==1)
        await C.locator('#ph').type('9999900012',delay=20);await pg.wait_for_timeout(1200)
        check('10th digit typed → OTP sent, no button',await cf.evaluate("NAT.sends.length")==1 and 'Enter verification code' in await C.locator('body').inner_text())
        for i in range(4):
            for j,d in enumerate('111111'):await C.locator(f'#o{j}').fill(d)
            await pg.wait_for_timeout(500)
        e=await C.locator('#e').inner_text();sh=await C.locator('#l2otp').get_attribute('class')
        check('wrong code: shake, boxes cleared, "Wrong code. 1 tries left"','1 tries left' in e and 'l2shake' in (sh or '') and await C.locator('#o0').input_value()=='',e)
        for j,d in enumerate('222222'):await C.locator(f'#o{j}').fill(d)
        await pg.wait_for_timeout(800)
        t=await C.locator('body').inner_text()
        check('5th wrong code: back to the number, "Try again in 10 minutes"','10 minutes' in t and await C.locator('#ph').count()==1,t[:200])
        await C.locator('#ph').fill('');await C.locator('#ph').type('9999900012',delay=10);await pg.wait_for_timeout(600)
        check('locked number: no new OTP for 10 minutes',await cf.evaluate("NAT.sends.length")==1 and 'min' in await C.locator('#e').inner_text())
        # ---------- instant verification (no SMS)
        await cf.evaluate(STUB,'+919999900013');await cf.evaluate("NAT.mode='instant';login()");await pg.wait_for_timeout(1000)
        await cf.evaluate("NAT.ls.instant&&NAT.ls.instant({idToken:'idt-9999900013'})");await pg.wait_for_timeout(2000)
        check('instant verification: server swap → signed in',await cf.evaluate("S.logged===true&&CUID==='u9999900013'"))
        # ---------- Google's popup with a wrong country code ("+44" + SIM number saved as 91…)
        await cf.evaluate("CL.logout();S.logged=false;save()");await cf.evaluate(STUB,'+44919999900015');await cf.evaluate("login()");await pg.wait_for_timeout(1000)
        check('popup "+44919999900015" → OTP to 9999900015',await cf.evaluate("NAT.sends.length&&NAT.sends[0].phone")=='9999900015')
        # ---------- Android "Allow" popup (SmsOtp, User Consent): started before the native send, its code signs in
        await cf.evaluate("CL.logout();S.logged=false;save()");await cf.evaluate(STUB,'+919999900016')
        await cf.evaluate("""()=>{NAT.sms=[];window.Capacitor.nativePromise=(pl,m,o)=>{NAT.sms.push(pl+'.'+m+':'+NAT.sends.length);
          return pl==='SmsOtp'&&m==='start'?new Promise(r=>setTimeout(()=>r({code:'123456'}),900)):Promise.resolve({})}}""")
        await cf.evaluate("login()");await pg.wait_for_timeout(3000)
        sm=await cf.evaluate("NAT.sms")
        check('Allow popup started BEFORE the SMS send, its code fills the boxes and signs in',sm[:1]==['SmsOtp.start:0'] and await cf.evaluate("S.logged===true") and 'otp-autofilled' in await cf.evaluate("VCTLOGIN.marks()"),sm)
        await cf.evaluate("CL.logout();S.logged=false;save()");await cf.evaluate(STUB,'+919999900017')
        await cf.evaluate("""()=>{NAT.sms=[];window.Capacitor.nativePromise=(pl,m)=>{NAT.sms.push(pl+'.'+m);return pl==='SmsOtp'&&m==='start'?new Promise(()=>{}):Promise.resolve({})};
          window.Capacitor.Plugins.VctAuth.send=()=>Promise.reject({code:'too-many-requests'})}""")
        await cf.evaluate("login()");await pg.wait_for_timeout(1500)
        bt=' '.join((await C.locator('body').inner_text()).split())
        check('first send throttled → Allow popup stopped, code screen with "Resend SMS" at once (no 30 s wait) + message',await cf.evaluate("NAT.sms")==['SmsOtp.start','SmsOtp.stop'] and 'Resend SMS' in bt and 'Resend in' not in bt and 'could not be sent now' in bt,bt[:200])
        await cf.evaluate("CL.logout();S.logged=false;save()")
        # ---------- the phone reloaded the app while the Allow popup was open (owner's 29 Nov recording): back to the code screen
        await cf.evaluate("CL.logout();S.logged=false;save()");await cf.evaluate(STUB,'+919999900018')
        await cf.evaluate("""()=>{NAT.sms=[];window.Capacitor.nativePromise=(pl,m)=>{NAT.sms.push(pl+'.'+m);
          return pl==='SmsOtp'&&m==='start'?new Promise(()=>{}):pl==='SmsOtp'&&m==='last'?Promise.resolve({code:'123456'}):Promise.resolve({})}}""")
        await cf.evaluate("login()");await pg.wait_for_timeout(1500)
        pdx=await cf.evaluate("JSON.parse(localStorage.getItem('vct-otp-pend')||'null')")
        check('OTP on its way is kept (phone, request id) while the code screen is open',pdx and pdx['phone']=='9999900018' and pdx['vid']=='vid-9999900018',pdx)
        await cf.evaluate("NAT.sends=[];login()");await pg.wait_for_timeout(2000)   # the "reloaded" page starts the login again
        check('reloaded page: no new SMS, code from the earlier Allow fills in and signs in, nothing kept afterwards',await cf.evaluate("NAT.sends.length")==0 and 'SmsOtp.last' in await cf.evaluate("NAT.sms") and await cf.evaluate("S.logged===true") and 'otp-resumed' in await cf.evaluate("VCTLOGIN.marks()") and await cf.evaluate("localStorage.getItem('vct-otp-pend')") is None,await cf.evaluate("NAT.sms"))
        await cf.evaluate("CL.logout();S.logged=false;save()");await cf.evaluate(STUB,'+919999900018')
        await cf.evaluate("localStorage.setItem('vct-otp-pend',JSON.stringify({app:'customer',phone:'9999900018',vid:'vid-x',at:Date.now()-6*60e3}))")
        await cf.evaluate("login()");await pg.wait_for_timeout(1200)
        pdn=await cf.evaluate("JSON.parse(localStorage.getItem('vct-otp-pend')||'null')")
        check('a kept OTP older than 5 minutes is dropped: normal start (number popup, a NEW SMS)',await cf.evaluate("NAT.hints")==1 and len(await cf.evaluate("NAT.sends"))==1 and pdn and pdn['vid']=='vid-9999900018',pdn)
        await cf.evaluate("VCTLOGIN.stop();localStorage.removeItem('vct-otp-pend');CL.logout();S.logged=false;save()")
        # ---------- 1.0.34 diagnostic build: the native event log goes to the server once per change, no UI
        await cf.evaluate(STUB,'+919999900019');await cf.evaluate("window.Capacitor.Plugins.VctAuth.diag=()=>Promise.resolve({log:'11-29 22:50:00.000 p1 act.create restored=false'});NAT.mode='cancel'")
        await cf.evaluate("localStorage.removeItem('vct-diag-up');login()");await pg.wait_for_timeout(3500)
        dg=await pg.evaluate("window.DIAG||[]")
        check('diagnostic log uploaded once (app, device id), login screen unchanged',len(dg)==1 and dg[0]['app']=='customer' and len(dg[0]['dev'])==16 and 'act.create' in dg[0]['log'] and 'Mobile number' in await C.locator('body').inner_text(),dg)
        await cf.evaluate("login()");await pg.wait_for_timeout(3500)
        check('same log is not sent again',len(await pg.evaluate("window.DIAG||[]"))==1)
        await cf.evaluate("VCTLOGIN.stop()")
        # ---------- 1.0.37: a failure reported after the code screen opened → "Resend SMS" at once
        await cf.evaluate(STUB,'+919999900020');await cf.evaluate("login()");await pg.wait_for_timeout(1200)
        await cf.evaluate("NAT.ls.failed&&NAT.ls.failed({code:'send-failed'})");await pg.wait_for_timeout(600)
        bt=' '.join((await C.locator('body').inner_text()).split())
        check('later send failure on the code screen → "Resend SMS" at once + message','Resend SMS' in bt and 'Resend in' not in bt and 'Could not send the OTP' in bt,bt[:200])
        await cf.evaluate("VCTLOGIN.stop();localStorage.removeItem('vct-otp-pend')")
        # ---------- rate limit: 5 OTPs an hour
        await cf.evaluate("CL.logout();S.logged=false;save()");await pg.evaluate("window.MOCK_RATE=true;window.OTPRATE={'+919999900014':[Date.now()-1e3,Date.now()-2e3,Date.now()-3e3,Date.now()-4e3,Date.now()-5e3]}")
        await cf.evaluate(STUB,'+919999900014');await cf.evaluate("login()");await pg.wait_for_timeout(1000)
        check('6th OTP in an hour refused before sending','Only 5 OTPs an hour' in await C.locator('#e').inner_text() and await cf.evaluate("NAT.sends.length")==0)
        # ---------- driver
        await df.evaluate(STUB,'+918220201462');await df.evaluate("S.lang='en';login()");await pg.wait_for_timeout(1500)
        check('driver app: the office number gets an OTP (owner demo, as before)',await df.evaluate("NAT.sends.length")==1 and 'Enter verification code' in await D.locator('body').inner_text())
        await df.evaluate(STUB,'+919999900077');await df.evaluate("S.lang='en';login()");await pg.wait_for_timeout(1500)
        t=' '.join((await D.locator('body').inner_text()).split())
        check('driver: unregistered number → no OTP, "This number is not registered", call office + apply',await df.evaluate("NAT.sends.length")==0 and 'This number is not registered' in t and await D.locator('#l2call').get_attribute('href')=='tel:+919344039933' and await D.locator('#l2join').count()==1,t[:200])
        await pg.evaluate("(()=>{const d=MOCK.store.get('drivers/+919999900002');d.blocked=true;d.blockWhy='Insurance expired';MOCK.store.set('drivers/+919999900002',d)})()")
        await df.evaluate(STUB,'+919999900002');await df.evaluate("login()");await pg.wait_for_timeout(1200)
        t=' '.join((await D.locator('body').inner_text()).split())
        check('driver: blocked → "Your account is on hold — Reason: Insurance expired", no OTP','Your account is on hold' in t and 'Reason: Insurance expired' in t and await df.evaluate("NAT.sends.length")==0,t[:200])
        await pg.evaluate("(()=>{const d=MOCK.store.get('drivers/+919999900002');d.blocked=false;d.blockWhy='';MOCK.store.set('drivers/+919999900002',d)})()")
        await df.evaluate(STUB,'+919999900002');await df.evaluate("login()");await pg.wait_for_timeout(1000)
        t=' '.join((await D.locator('body').inner_text()).split())
        check('driver OTP screen (title on the number screen was "Enter your Phone Number to Drive")','Sent to 99XXXXXX02' in t)
        await df.evaluate("NAT.ls.code({code:'123456',vid:'vid-9999900002'})");await pg.wait_for_timeout(3000)
        ht=' '.join((await D.locator('body').inner_text()).split());sess=((await pg.evaluate("MOCK.store.get('driverSess/+919999900002')")) or {}).get('id')
        check('driver home: "Hi! Good …, Test", session claimed for this phone','Hi! Good' in ht and sess and len(sess)>=8 and sess==await df.evaluate("MYSESS"),(ht[:160],sess))
        await pg.evaluate("(()=>{const d=MOCK.store.get('drivers/+919999900002');d.online=true;MOCK.store.set('drivers/+919999900002',d)})()")
        # 1.0.37: one-phone-per-driver is OFF unless config/app.singleDeviceEnabled === true (owner, 30 Nov)
        await pg.evaluate("MOCK.fs.setDoc({path:'driverSess/+919999900002'},{id:'otherphone00000'})");await pg.wait_for_timeout(2500)
        t=' '.join((await D.locator('body').inner_text()).split())
        check('flag off (default): a different session id does NOT log this phone out; still on driver home',await df.evaluate("S.logged===true") and 'Hi! Good' in t and 'another phone' not in t,t[:160])
        await pg.evaluate("(()=>{const c=MOCK.store.get('config/app')||{};c.singleDeviceEnabled=true;MOCK.fs.setDoc({path:'config/app'},c)})()");await pg.wait_for_timeout(800)
        await pg.evaluate("MOCK.fs.setDoc({path:'driverSess/+919999900002'},{id:'otherphone12345'})");await pg.wait_for_timeout(1500)
        t=' '.join((await D.locator('body').inner_text()).split())
        check('flag ON: login on another phone → this one logs out with a message',await df.evaluate("S.logged===false") and 'You logged in on another phone' in t,t[:200])
        check('the new phone stays ON: the old phone writes nothing to the driver record',(await pg.evaluate("MOCK.store.get('drivers/+919999900002')")).get('online') is True)
        await df.evaluate("NAT.mode='cancel';localStorage.removeItem('vct-otp-pend');login()");await pg.wait_for_timeout(500)
        check('number screen: "Enter your Phone Number to Drive" + "Change registered number" (WhatsApp office)','Enter your Phone Number to Drive' in await D.locator('body').inner_text() and (await D.locator('#chreg').get_attribute('href')).startswith('https://wa.me/919344039933'),(await df.evaluate("localStorage.getItem('vct-otp-pend')"),(await D.locator('body').inner_text())[:120]))
        check('no page errors',not errs,errs[:3])
        await b.close()
    print('RESULT',('PASS' if all(res) else 'FAIL'),f'{sum(res)}/{len(res)}')
asyncio.run(main())
