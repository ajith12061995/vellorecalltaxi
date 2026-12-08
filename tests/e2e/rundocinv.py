# Outside driver without documents (drivers/{phone}.temp): after the first ride the driver app invites him to send
# Aadhaar, licence and RC — benefit first, "later" allowed, once a day, never during a ride. Office (owner) clears the flag.
import asyncio,urllib.parse
from playwright.async_api import async_playwright
B='http://localhost:8765/tests/e2e/out/'
res=[]
def check(n,c,i=''):res.append(bool(c));print(('PASS ' if c else 'FAIL ')+n,i)
SEED="""(()=>{const t=Date.now();MOCK.store.set('drivers/+919655000002',{name:'Out Mani',veh:'sedan',plate:'TN 23 OM 0002',model:'Dzire',wallet:0,rating:5,online:false,temp:true,docs:{},createdAt:{__ts:true}})})()"""
async def login(pg,D,ph):
    await D.locator('#ph').fill(ph);await D.locator('#go').click();await pg.wait_for_timeout(600)
    for i,c in enumerate('123456'):await D.locator(f'#o{i}').fill(c)
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch();ctx=await b.new_context(viewport={'width':1900,'height':950},geolocation={'latitude':12.955,'longitude':79.139},permissions=['geolocation'])
        pg=await ctx.new_page();errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto(B+'harness_x.html');await pg.wait_for_timeout(2500)
        await pg.evaluate(SEED)
        O=pg.frame_locator('#o');of=pg.frame(url=B+'o2.html');D=pg.frame_locator('#d');df=pg.frame(url=B+'d2.html')
        await login(pg,D,'9655000002');await pg.wait_for_timeout(6500)
        txt=await df.evaluate("(document.querySelector('.modal')||{}).innerText||''");print(txt.replace('\n',' | ')[:260])
        check('invitation shown: benefit first, three documents named',('ride' in txt) and all(x in txt for x in ['Aadhaar','RC']) and ('Licence' in txt or 'licence' in txt))
        href=await D.locator('#dinow').get_attribute('href') or ''
        check('WhatsApp button goes to the driver-help number with his name + plate',href.startswith('https://wa.me/919344039933?text=') and 'Out Mani' in urllib.parse.unquote(href) and 'TN 23 OM 0002' in urllib.parse.unquote(href),href[:70])
        check('"Later" is offered',await D.locator('#dilater').count()==1)
        await pg.screenshot(path='shots/docinv1.png')
        await D.locator('#dilater').click();await pg.wait_for_timeout(300)
        check('later closes it',await D.locator('.modal').count()==0)
        await df.evaluate("home()");await pg.wait_for_timeout(5000)
        check('not shown again the same day',await D.locator('.modal').count()==0)
        # next day, but a ride is assigned → no invitation over the ride
        await df.evaluate("localStorage.removeItem('vct_docinv')")
        await pg.evaluate("""MOCK.fs.setDoc({path:'bookings/bkd1'},{status:'assigned',driverPhone:'+919655000002',driverName:'Out Mani',custName:'Kala',veh:'sedan',vehEn:'Sedan',vehTa:'Sedan',fare:300,km:6,kind:'ride',src:'phone',pay:'cash',
          from:{ta:'Katpadi',en:'Katpadi',lat:12.9716,lon:79.1376},to:{ta:'CMC',en:'CMC',lat:12.9246,lon:79.1356},createdAt:{__ts:true},assignedAt:{__ts:true},when:Date.now()})""")
        await pg.wait_for_timeout(6500)
        onride=await df.evaluate("JSON.stringify(J||null).includes('bkd1')")
        check('ride open and no invitation on top of it',onride and await D.locator('#dinow').count()==0,onride)
        # office: owner marks documents received
        await O.locator('#ph').fill('8220201462');await O.locator('#lgn').click();await pg.wait_for_timeout(300)
        await O.locator('#otp').fill('123456');await pg.wait_for_timeout(2500)
        await of.evaluate("S.sec='drv';save();show()");await pg.wait_for_timeout(900)
        check('office shows the button only for the outside driver',await of.evaluate("[...document.querySelectorAll('[data-dok]')].map(x=>x.dataset.dok).join()")=='+919655000002')
        await O.locator('[data-dok]').first.click();await pg.wait_for_timeout(300);await O.locator('#doky').click();await pg.wait_for_timeout(900)
        d=await pg.evaluate("MOCK.store.get('drivers/+919655000002')")
        check('flag cleared, nothing else changed',d.get('temp') is False and d.get('wallet')==0 and d.get('plate')=='TN 23 OM 0002' and d.get('veh')=='sedan',{k:d.get(k) for k in ['temp','wallet','plate']})
        # ride over + new day → regular driver gets no invitation
        await pg.evaluate("MOCK.fs.updateDoc({path:'bookings/bkd1'},{status:'cancelled',cancelReason:'office'})");await pg.wait_for_timeout(2500)
        await df.evaluate("localStorage.removeItem('vct_docinv');try{J=null}catch(e){};home()");await pg.wait_for_timeout(5500)
        check('regular driver: no invitation',await df.evaluate("DME.temp")==False and await D.locator('#dinow').count()==0)
        # staff do not get the button
        await pg.evaluate("MOCK.fs.updateDoc({path:'drivers/+919655000002'},{temp:true})");await pg.wait_for_timeout(900)
        await of.evaluate("S.role='staff';S.sec='drv';show()");await pg.wait_for_timeout(700)
        check('staff: no button',await O.locator('[data-dok]').count()==0)
        check('no page errors',not errs,errs[:3])
        await b.close()
    print('RESULT','PASS' if all(res) else 'FAIL',f'{sum(res)}/{len(res)}')
asyncio.run(main())
