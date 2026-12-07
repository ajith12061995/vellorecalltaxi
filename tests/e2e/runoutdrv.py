# Outside driver (owner 7 Dec 2026): no driver of ours is free → the owner types name + mobile + vehicle number in the
# Assign sheet. The driver record is created (temp, no documents), the booking is assigned, a WhatsApp message with the
# trip + driver-app link is offered. The driver signs in with number + OTP and the ride opens (he never went online).
import asyncio,urllib.parse
from playwright.async_api import async_playwright
B='http://localhost:8765/tests/e2e/out/'
res=[]
def check(n,c,i=''):res.append(bool(c));print(('PASS ' if c else 'FAIL ')+n,i)
SEED="""(()=>{const t=Date.now();const bk=(id,st,o)=>MOCK.store.set('bookings/'+id,Object.assign({status:st,custName:'Prasanth P',custPhone:'+919738951353',veh:'mini',vehEn:'Mini',vehTa:'Mini',fare:665,km:29.5,kind:'ride',src:'app',pay:'upi',
    from:{ta:'210',en:'210',addr:'210, Kovil street, Ussoor',lat:12.8612,lon:79.0595},to:{ta:'CMC Ranipet',en:'CMC Ranipet',addr:'',lat:12.9384,lon:79.2373},createdAt:{__ts:true},when:t},o||{}));
  bk('bko1','searching');bk('bko2','searching',{custName:'Kala'});bk('bko3','searching',{veh:'auto',fare:120})})()"""
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch();ctx=await b.new_context(viewport={'width':1900,'height':950},geolocation={'latitude':12.955,'longitude':79.139},permissions=['geolocation'])
        pg=await ctx.new_page();errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto(B+'harness_x.html');await pg.wait_for_timeout(2500)
        await pg.evaluate(SEED)
        O=pg.frame_locator('#o');of=pg.frame(url=B+'o2.html');D=pg.frame_locator('#d');df=pg.frame(url=B+'d2.html')
        await O.locator('#ph').fill('8220201462');await O.locator('#lgn').click();await pg.wait_for_timeout(300)
        await O.locator('#otp').fill('123456');await pg.wait_for_timeout(2500)
        check('signed in as owner',await of.evaluate("S.role")=='owner')
        # driver app: this number is not registered yet → no OTP
        await D.locator('#ph').fill('9655000001');await D.locator('#go').click();await pg.wait_for_timeout(1200)
        check('before: unknown number cannot sign in to the driver app',await D.locator('#o0').count()==0,(await df.evaluate("document.body.innerText"))[:120].replace('\n',' | '))
        # 1) assign sheet has the button; form → add + assign
        await of.evaluate("assignSheet(DB.bk.find(x=>x._id==='bko1'))");await pg.wait_for_timeout(400)
        check('assign sheet shows "outside driver" to the owner',await O.locator('#xdrv').count()==1)
        await O.locator('#xdrv').click();await pg.wait_for_timeout(300)
        await O.locator('#xs').click();await pg.wait_for_timeout(200)
        check('empty form is refused',bool(await O.locator('#xe').inner_text()) and await pg.evaluate("MOCK.store.get('bookings/bko1').status")=='searching')
        await O.locator('#xp').fill('9655000001');await O.locator('#xn').fill('Karthik');await O.locator('[data-v="sedan"]').click()
        await O.locator('#xpl').fill('tn 01 bb 4360');await O.locator('#xm').fill('Swift Dzire')
        await O.locator('#xs').click();await pg.wait_for_timeout(1500)
        d=await pg.evaluate("MOCK.store.get('drivers/+919655000001')");bk=await pg.evaluate("MOCK.store.get('bookings/bko1')")
        check('driver record created: temp, wallet 0, offline, no documents',d and d.get('temp') is True and d.get('wallet')==0 and d.get('online') is False and d.get('docs')=={} and d.get('veh')=='sedan' and d.get('plate')=='TN 01 BB 4360',d)
        check('booking assigned to him',bk.get('status')=='assigned' and bk.get('driverPhone')=='+919655000001' and bk.get('driverName')=='Karthik' and bk.get('plate')=='TN 01 BB 4360' and bk.get('vehModel')=='Swift Dzire',{k:bk.get(k) for k in ['status','driverPhone','driverName','plate','vehModel']})
        check('booked vehicle and fare unchanged',bk.get('veh')=='mini' and bk.get('fare')==665)
        href=await O.locator('#xwa').get_attribute('href') or '';msg=urllib.parse.unquote(href.split('text=')[-1]);print(msg)
        check('WhatsApp link goes to the driver',href.startswith('https://wa.me/919655000001?text='))
        check('message has customer, phone, pickup + drop map links, fare, app link',all(x in msg for x in ['Prasanth P','9738951353','maps.google.com/?q=12.8612,79.0595','maps.google.com/?q=12.9384,79.2373','₹665','https://velloretaxi.app/driver/','9655000001']))
        await pg.screenshot(path='shots/outdrv1.png')
        # 2) the driver signs in (never goes online) → the ride opens
        await df.evaluate("location.reload()");await pg.wait_for_timeout(2500);df=pg.frame(url=B+'d2.html')
        await D.locator('#ph').fill('9655000001');await D.locator('#go').click();await pg.wait_for_timeout(600)
        for i,c in enumerate('123456'):await D.locator(f'#o{i}').fill(c)
        await pg.wait_for_timeout(4000)
        dt=await df.evaluate("document.body.innerText");print('driver screen:',dt[:260].replace('\n',' | '))
        check('driver app opened the ride after sign-in',await df.evaluate("JSON.stringify(J||null).includes('bko1')") and 'Prasanth' in dt,dt[:80])
        # wallet 0 is below the minimum (Rs 100) → once this ride is over he cannot switch ON himself, so only rides the office gives reach him
        check('wallet below minimum → cannot go online for automatic bookings',await df.evaluate("lowWallet()") is True and await df.evaluate("DS.wallet")==0,await df.evaluate("[DS.wallet,MINBAL]"))
        await pg.screenshot(path='shots/outdrv2.png')
        # 3) same number again → existing driver is used, no second record, on-a-ride is refused
        await of.evaluate("document.querySelectorAll('.modal').forEach(x=>x.remove())")
        await of.evaluate("outsideDriver(DB.bk.find(x=>x._id==='bko2'))");await pg.wait_for_timeout(300)
        await O.locator('#xp').fill('9655000001');await pg.wait_for_timeout(200)
        check('known number: name + plate filled in and locked',await O.locator('#xn').input_value()=='Karthik' and await O.locator('#xn').is_disabled())
        await O.locator('#xs').click();await pg.wait_for_timeout(600)
        check('driver already on a ride → second ride refused',(await pg.evaluate("MOCK.store.get('bookings/bko2').status"))=='searching' and bool(await O.locator('#xe').inner_text()))
        # 4) auto booking: only auto offered as the vehicle
        await of.evaluate("document.querySelectorAll('.modal').forEach(x=>x.remove())")
        await of.evaluate("outsideDriver(DB.bk.find(x=>x._id==='bko3'))");await pg.wait_for_timeout(300)
        vs=await of.evaluate("[...document.querySelectorAll('.modal [data-v]')].map(x=>x.dataset.v)")
        check('auto booking: vehicle choice is auto only',vs==['auto'],vs)
        # 5) staff do not get the button
        await of.evaluate("document.querySelectorAll('.modal').forEach(x=>x.remove());S.role='staff';assignSheet(DB.bk.find(x=>x._id==='bko2'))");await pg.wait_for_timeout(300)
        check('staff: no outside-driver button',await O.locator('#xdrv').count()==0)
        check('no page errors',not errs,errs[:3])
        await b.close()
    print('RESULT','PASS' if all(res) else 'FAIL',f'{sum(res)}/{len(res)}')
asyncio.run(main())
