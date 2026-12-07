# Office closes a ride (owner 7 Dec 2026): the driver did not use the app (outside driver) and the trip is over.
# Owner only: "Ride finished" → amount + Cash/UPI → booking done. Amount is written only when it differs from the booked fare.
import asyncio
from playwright.async_api import async_playwright
B='http://localhost:8765/tests/e2e/out/'
res=[]
def check(n,c,i=''):res.append(bool(c));print(('PASS ' if c else 'FAIL ')+n,i)
SEED="""(()=>{const t=Date.now();MOCK.store.set('drivers/+919999900031',{name:'Karthik',veh:'mini',plate:'TN 05 BB 4736',model:'Swift',wallet:0,rating:5,online:false,createdAt:{__ts:true}});
  const bk=(id,st,o)=>MOCK.store.set('bookings/'+id,Object.assign({status:st,custName:'Prasanth P',custPhone:'+919738951353',veh:'mini',vehEn:'Mini',vehTa:'Mini',fare:665,km:29.5,kind:'ride',src:'app',pay:'upi',
    from:{ta:'Ussoor',en:'Ussoor',lat:12.8612,lon:79.0595},to:{ta:'CMC Ranipet',en:'CMC Ranipet',lat:12.9384,lon:79.2373},createdAt:{__ts:true},when:t},
    st==='searching'?{}:{driverPhone:'+919999900031',driverName:'Karthik',plate:'TN 05 BB 4736',assignedAt:{__ts:true}},o||{}));
  bk('bkf1','assigned');bk('bkf2','ontrip',{pay:'cash',custName:'Kala'});bk('bkf3','searching',{custName:'Mala'})})()"""
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch();ctx=await b.new_context(viewport={'width':1900,'height':950})
        pg=await ctx.new_page();errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto(B+'harness_x.html');await pg.wait_for_timeout(2500)
        await pg.evaluate(SEED)
        O=pg.frame_locator('#o');of=pg.frame(url=B+'o2.html')
        await O.locator('#ph').fill('8220201462');await O.locator('#lgn').click();await pg.wait_for_timeout(300)
        await O.locator('#otp').fill('123456');await pg.wait_for_timeout(2500)
        await of.evaluate("S.sec='book';BT='live';save();show()");await pg.wait_for_timeout(900)
        fins=await of.evaluate("[...document.querySelectorAll('[data-fin]')].map(x=>x.dataset.fin).sort()")
        check('owner: button on the assigned and on-trip rides only',fins==['BBKF1','BBKF2'],fins)
        # 1) default amount, UPI
        await O.locator('[data-fin="BBKF1"]').first.click();await pg.wait_for_timeout(300)
        check('amount is the booked fare, payment as booked',await O.locator('#fa').input_value()=='665' and await of.evaluate("document.querySelector('.modal [data-fp=upi]').classList.contains('on')"))
        await pg.screenshot(path='shots/offdone1.png')
        await O.locator('#fa').fill('');await O.locator('#fy').click();await pg.wait_for_timeout(200)
        check('empty amount refused',(await pg.evaluate("MOCK.store.get('bookings/bkf1').status"))=='assigned' and bool(await O.locator('#fe').inner_text()))
        await O.locator('#fa').fill('665');await O.locator('#fy').click();await pg.wait_for_timeout(900)
        d=await pg.evaluate("MOCK.store.get('bookings/bkf1')")
        check('ride closed: done, UPI, closed by office',d.get('status')=='done' and d.get('pay')=='upi' and d.get('closedBy')=='office' and bool(d.get('doneAt')) and bool(d.get('paidAt')),{k:d.get(k) for k in ['status','pay','closedBy']})
        check('same amount → booked fare untouched, no fareFinal',d.get('fare')==665 and 'fareFinal' not in d)
        check('driver, vehicle unchanged',d.get('driverPhone')=='+919999900031' and d.get('veh')=='mini')
        # 2) different amount, switch to UPI from cash
        await of.evaluate("S.sec='book';BT='live';show()");await pg.wait_for_timeout(700)
        await O.locator('[data-fin="BBKF2"]').first.click();await pg.wait_for_timeout(300)
        check('cash booking opens with Cash selected',await of.evaluate("document.querySelector('.modal [data-fp=cash]').classList.contains('on')"))
        await O.locator('#fa').fill('700');await O.locator('.modal [data-fp="upi"]').click();await O.locator('#fy').click();await pg.wait_for_timeout(900)
        d=await pg.evaluate("MOCK.store.get('bookings/bkf2')")
        check('different amount → fareFinal 700, booked fare kept, UPI',d.get('status')=='done' and d.get('fareFinal')==700 and d.get('fare')==665 and d.get('pay')=='upi',{k:d.get(k) for k in ['status','fareFinal','fare','pay']})
        await of.evaluate("S.sec='book';BT='live';show()");await pg.wait_for_timeout(700)
        check('closed rides left the live list',await O.locator('[data-fin]').count()==0)
        # 3) owner-only: function refuses and no button for staff
        await pg.evaluate("MOCK.fs.updateDoc({path:'bookings/bkf3'},{status:'assigned',driverPhone:'+919999900031',driverName:'Karthik'})");await pg.wait_for_timeout(900)
        await of.evaluate("S.role='staff';S.sec='book';BT='live';show()");await pg.wait_for_timeout(700)
        n=await O.locator('[data-fin]').count();await of.evaluate("finishSheet(DB.bk.find(x=>x._id==='bkf3'))");await pg.wait_for_timeout(200)
        check('staff: no button, sheet does not open',n==0 and await O.locator('#fy').count()==0)
        check('no page errors',not errs,errs[:3])
        await b.close()
    print('RESULT','PASS' if all(res) else 'FAIL',f'{sum(res)}/{len(res)}')
asyncio.run(main())
