# Office assign → any car (owner 7 Dec 2026): "never tell a customer 'no vehicle'".
# A Mini booking can go to a free Sedan / MPV driver; same type is listed first; booked vehicle + fare stay unchanged.
# Auto / bike bookings still list only their own type.
import asyncio
from playwright.async_api import async_playwright
B='http://localhost:8765/tests/e2e/out/'
res=[]
def check(n,c,i=''):res.append(bool(c));print(('PASS ' if c else 'FAIL ')+n,i)
SEED="""(()=>{const t=Date.now(),D=(ph,name,veh,plate,lat,lon,busy)=>{MOCK.store.set('drivers/'+ph,{name,veh,plate,model:'X',wallet:500,rating:5,online:!busy,createdAt:{__ts:true}});
  MOCK.store.set('live/'+ph,{lat,lon,online:!busy,busy:false,bk:'',veh,updatedAt:{__ms:t-5000}})};
  D('+919999900021','Sedan Siva','sedan','TN 23 SS 2101',12.9690,79.1430);
  D('+919999900022','Mpv Mani','suv','TN 23 MM 2202',12.9500,79.1300);
  D('+919999900023','Auto Arul','auto','TN 23 AA 2303',12.9700,79.1440);
  D('+919999900024','Mini Busy','mini','TN 23 MB 2404',12.9700,79.1440,true);
  const bk=(id,veh,fare)=>MOCK.store.set('bookings/'+id,{status:'searching',custName:'Priya',veh,vehEn:veh,vehTa:veh,fare,km:6,kind:'ride',src:'phone',pay:'cash',
    from:{ta:'காட்பாடி',en:'Katpadi',lat:12.9716,lon:79.1376},to:{ta:'CMC',en:'CMC',lat:12.9246,lon:79.1356},createdAt:{__ts:true},when:t});
  bk('bkm','mini',665);bk('bka','auto',120)})()"""
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch();ctx=await b.new_context(viewport={'width':1500,'height':950})
        pg=await ctx.new_page();errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto(B+'harness_x.html');await pg.wait_for_timeout(2500)
        await pg.evaluate(SEED)
        O=pg.frame_locator('#o');of=pg.frame(url=B+'o2.html');D=pg.frame_locator('#d');df=pg.frame(url=B+'d2.html')
        # a Sedan driver (+919999900002) is signed in and ON in the driver app
        await D.locator('#ph').fill('9999900002');await D.locator('#go').click();await pg.wait_for_timeout(300)
        for i,d in enumerate('123456'):await D.locator(f'#o{i}').fill(d)
        await pg.wait_for_timeout(1200);await D.locator('#ons').click();await pg.wait_for_timeout(1500)
        await O.locator('#ph').fill('8220201462');await O.locator('#lgn').click();await pg.wait_for_timeout(300)
        await O.locator('#otp').fill('123456');await pg.wait_for_timeout(2500)
        st=await of.evaluate("DB.drv.map(d=>d.id+':'+d.veh+':'+d.status).join(' ')");print('drivers',st)
        # 1) Mini booking, no free Mini → warn + Sedan & MPV offered under "Other cars", nearest first, Assign enabled
        await of.evaluate("assignSheet(DB.bk.find(x=>x._id==='bkm'))");await pg.wait_for_timeout(400)
        txt=await of.evaluate("document.querySelector('.modal').innerText")
        ids=await of.evaluate("[...document.querySelectorAll('[data-d]')].map(x=>x.dataset.d)")
        check('no free Mini is said',('Mini' in txt) and ('இல்லை' in txt or 'No ' in txt),txt[:300])
        check('other cars heading shown with fare kept',('மற்ற வண்டிகள்' in txt or 'Other cars' in txt) and '665' in txt)
        check('Sedan + MPV offered, nearest (Sedan) first, no auto/busy mini',ids[0]=='+919999900021' and '+919999900022' in ids and not {'+919999900023','+919999900024'}&set(ids),ids)
        check('Assign button enabled',await of.evaluate("!document.querySelector('#asg').disabled"))
        await pg.screenshot(path='shots/anyveh1.png')
        # pick the MPV explicitly and assign
        await of.evaluate("document.querySelector('[data-d=\"+919999900022\"]').click()");await of.evaluate("document.querySelector('#asg').click()")
        await pg.wait_for_timeout(800)
        d=await pg.evaluate("MOCK.store.get('bookings/bkm')")
        check('booking sent to the MPV driver',d.get('driverPhone')=='+919999900022' and d.get('status')=='assigned',{k:d.get(k) for k in ['driverPhone','status','plate']})
        check('booked vehicle and fare unchanged',d.get('veh')=='mini' and d.get('fare')==665,{k:d.get(k) for k in ['veh','fare']})
        # 2) Auto booking: only autos listed
        await of.evaluate("document.querySelectorAll('.modal').forEach(x=>x.remove())")
        await of.evaluate("assignSheet(DB.bk.find(x=>x._id==='bka'))");await pg.wait_for_timeout(400)
        ids=await of.evaluate("[...document.querySelectorAll('[data-d]')].map(x=>x.dataset.d)")
        check('auto booking lists only the auto',ids==['+919999900023'],ids)
        # 3) Same type free → listed first, other cars after
        await pg.evaluate("MOCK.fs.updateDoc({path:'live/+919999900024'},{online:true}),MOCK.fs.updateDoc({path:'drivers/+919999900024'},{online:true})");await pg.wait_for_timeout(1500)
        await of.evaluate("document.querySelectorAll('.modal').forEach(x=>x.remove())")
        await of.evaluate("assignSheet(Object.assign({},DB.bk.find(x=>x._id==='bkm'),{status:'searching',driver:null}))");await pg.wait_for_timeout(400)
        ids=await of.evaluate("[...document.querySelectorAll('[data-d]')].map(x=>x.dataset.d)")
        check('free Mini first, then other cars',ids[:1]==['+919999900024'] and '+919999900021' in ids[1:],ids)
        # 4) Mini booking given by the office to the signed-in Sedan driver → his app opens the ride
        await pg.evaluate("MOCK.fs.updateDoc({path:'live/+919999900002'},{lat:12.9705,lon:79.1380,online:true})");await pg.wait_for_timeout(800)
        await pg.evaluate("""MOCK.fs.setDoc({path:'bookings/bkm3'},{status:'searching',custName:'Kala',veh:'mini',vehEn:'Mini',vehTa:'Mini',fare:665,km:6,kind:'ride',src:'phone',pay:'cash',
          from:{ta:'காட்பாடி',en:'Katpadi',lat:12.9716,lon:79.1376},to:{ta:'CMC',en:'CMC',lat:12.9246,lon:79.1356},createdAt:{__ts:true},when:Date.now()})""");await pg.wait_for_timeout(1500)
        await of.evaluate("document.querySelectorAll('.modal').forEach(x=>x.remove())")
        await of.evaluate("assignSheet(DB.bk.find(x=>x._id==='bkm3'))");await pg.wait_for_timeout(400)
        ids=await of.evaluate("[...document.querySelectorAll('[data-d]')].map(x=>x.dataset.d)")
        check('signed-in sedan driver offered for the Mini ride','+919999900002' in ids,ids)
        await of.evaluate("document.querySelector('[data-d=\"+919999900002\"]').click()");await of.evaluate("document.querySelector('#asg').click()")
        await pg.wait_for_timeout(3000)
        jb=await df.evaluate("JSON.stringify(J||null).includes('bkm3')");dt=await df.evaluate("document.body.innerText")
        print('driver J',jb,dt[:200].replace('\n',' | '))
        check('sedan driver app opened the Mini ride',jb and 'Kala' in dt and 'PICKUP' in dt,jb)
        await pg.screenshot(path='shots/anyveh2.png')
        check('no page errors',not errs,errs[:3])
        await b.close()
    print('RESULT','PASS' if all(res) else 'FAIL',f'{sum(res)}/{len(res)}')
asyncio.run(main())
