# Customer map (30 Nov, owner): ONLY really-online vehicles show = switch ON, free, position sent in the last 3 min;
# visitors see them too; with none live the pill becomes a call-office chip (never "0", never a made-up number).
import asyncio
from playwright.async_api import async_playwright
B='http://localhost:8765/tests/e2e/out/'
res=[]
def check(n,c,i=''):res.append(bool(c));print(('PASS ' if c else 'FAIL ')+n,i)
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch();ctx=await b.new_context(viewport={'width':1900,'height':880},geolocation={'latitude':12.9165,'longitude':79.1325},permissions=['geolocation'])
        pg=await ctx.new_page();errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto(B+'harness_x.html');await pg.wait_for_timeout(2500)
        await pg.evaluate("MOCK.store.set('config/app',{comm:0,minbal:100,office:'7200730416'})")
        C=pg.frame_locator('#c');cf=pg.frame(url=B+'c2.html')
        await C.locator('#go').click();await pg.wait_for_timeout(1500)   # guest home (not signed in)
        gh=await cf.evaluate("VGEO.gh((P[S.from]||P.home).lat,(P[S.from]||P.home).lon)")
        c=await cf.evaluate("JSON.stringify(P[S.from]||P.home)")
        # 30 Nov (owner): the customer sees ONLY really-online vehicles = switch ON, free, position sent in the last 3 min
        await pg.evaluate("""(g)=>{const t=Date.now();const c=(id,o)=>MOCK.store.set('cars/'+id,{lat:12.9165,lon:79.1330,gh:g,busy:false,veh:'sedan',...o});
          c('a',{online:true,on:true,updatedAt:{__ms:t-20000}});               // switch ON, phone reporting (20 s ago)
          c('b',{online:false,on:true,veh:'auto',updatedAt:{__ms:t-3*3600e3}});   // switch ON, phone silent 3 hours ("ghost")
          c('c',{online:false,on:false,updatedAt:{__ms:t-60000}});            // driver switched OFF
          c('d',{online:true,updatedAt:{__ms:t-30000}});                      // older driver app (no "on" field), reporting
          c('e',{online:true,updatedAt:{__ms:t-20*60e3}});                    // older driver app, quiet for 20 min
          c('f',{online:true,on:true,busy:true,updatedAt:{__ms:t-10000}});    // on a ride
          c('g',{online:true,on:true,veh:'auto',updatedAt:{__ms:t-150e3}});   // switch ON, last position 2.5 min ago
          c('h',{online:true,on:true,pwr:'off',updatedAt:{__ms:t-10000}});    // phone being switched off
          MOCK.notify&&MOCK.notify()}""",gh)
        await cf.evaluate("NEARKEY='';watchNear()");await pg.wait_for_timeout(1500)
        ids=sorted(await cf.evaluate("NEAR.map(n=>n.id)"))
        check('visitor who has not signed in sees the live vehicles',len(ids)>0,ids)
        check('shown: switch ON + position in the last 3 min (a, g), older app reporting (d)',ids==['a','d','g'],ids)
        check('not shown: silent 3 h ghost, switched OFF, older app quiet, on a ride, phone switching off',not any(x in ids for x in ['b','c','e','f','h']),ids)
        nb=' '.join((await C.locator('#nbc').inner_text()).split())
        check('the "nearby" count = live vehicles only (3)',nb.startswith('3 vehicles nearby'),nb)
        vt=await cf.evaluate("NEAR.find(n=>n.id==='g').veh")
        check('vehicle type kept for the map icon (auto)',vt=='auto',vt)
        # a phone that stops sending drops off within 3 min (checked every 30 s): move this page's clock 1 min ahead
        await cf.evaluate("(()=>{const r=Date.now;Date.now=()=>r()+60e3})()")
        await pg.evaluate("(g)=>MOCK.fs.setDoc({path:'cars/zz'},{lat:1,lon:1,gh:g,on:false})",gh);await pg.wait_for_timeout(800)
        ids=sorted(await cf.evaluate("NEAR.map(n=>n.id)"))
        check('g (2.5 min + 1 min = 3.5 min silent) dropped off; a and d stay',ids==['a','d'],ids)
        # a phone whose clock-based age looks old but whose position keeps CHANGING here is live (customer clock may be wrong)
        await pg.evaluate("(g)=>MOCK.fs.setDoc({path:'cars/b'},{lat:12.9165,lon:79.1330,gh:g,busy:false,veh:'auto',online:true,on:true,updatedAt:{__ms:Date.now()-10*60e3}})",gh);await pg.wait_for_timeout(800)
        ids=sorted(await cf.evaluate("NEAR.map(n=>n.id)"))
        check('b sends a new position (seen to change on this phone) → shown again',ids==['a','b','d'],ids)
        # nothing live: no "0", no made-up number — a call-office chip
        await pg.evaluate("()=>Promise.all(['a','b','d','g','e','f','h'].map(id=>MOCK.fs.deleteDoc({path:'cars/'+id})))");await pg.wait_for_timeout(800)
        check('visitor (no office number known before sign-in), nothing live: pill hidden, nothing made up',await C.locator('#nbc').is_hidden() and (await C.locator('#nbc').inner_text()).strip()=='')
        await cf.evaluate("CFG.office='7200730416';nearChip()")   # signed-in customers get the office number from config/app
        nb=' '.join((await C.locator('#nbc').inner_text()).split());href=await C.locator('#nbc').get_attribute('href')
        check('no live vehicle: chip "Call office for a ride" (tel: office), never "0 nearby"',await cf.evaluate("NEAR.length")==0 and 'Call office for a ride' in nb and href=='tel:+917200730416' and 'nearby' not in nb,(nb,href,await cf.evaluate("NEAR.map(n=>n.id)"),await pg.evaluate("[...MOCK.store.keys()].filter(k=>k.startsWith('cars/'))")))
        await pg.evaluate("(g)=>MOCK.fs.setDoc({path:'cars/n1'},{lat:12.9165,lon:79.1330,gh:g,busy:false,veh:'mini',online:true,on:true,updatedAt:{__ms:Date.now()+60e3}})",gh);await pg.wait_for_timeout(800)
        nb=' '.join((await C.locator('#nbc').inner_text()).split())
        check('a driver switches ON → "1 vehicle nearby" at once (no tel link)',nb.startswith('1 vehicle nearby') and await C.locator('#nbc').get_attribute('href') is None,nb)
        check('no page errors',not errs,errs[:2])
        await b.close()
    print('RESULT','PASS' if all(res) else 'FAIL',f'{sum(res)}/{len(res)}')
asyncio.run(main())
