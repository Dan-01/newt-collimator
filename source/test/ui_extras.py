import asyncio, base64, json, subprocess, time, os
from pathlib import Path
from playwright.async_api import async_playwright
TEST_HOOK = """
(() => {
  const orig = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { orig.call(this); if (this.id === 'dlgConfirm') setTimeout(() => document.getElementById('btnConfirmOk').click(), 50); };
  document.addEventListener('DOMContentLoaded', () => document.querySelectorAll('details').forEach((d) => (d.open = true)));
})();
"""

T = Path(__file__).parent; OUT = Path('/tmp/shots'); OUT.mkdir(exist_ok=True)
URL = (T.parent / 'dist/Collimation-Assistant.html').resolve().as_uri()
INIT = "window.__spoken=[]; try{ speechSynthesis.speak=(u)=>window.__spoken.push(u.text); }catch(e){}"
FOLDER_MOCK = '''async (files) => {
  window.__mk = (n) => { const bin = atob(files[n]); const u = new Uint8Array(bin.length); for (let i=0;i<u.length;i++) u[i]=bin.charCodeAt(i); return u; };
  window.__store = {};
  const root = {kind:'directory', name:'NINA', async *entries(){ for (const [n,f] of Object.entries(__store)) yield [n,{kind:'file', getFile: async()=>f}]; }};
  window.showDirectoryPicker = async () => root; }'''
async def wiz_run(pg, key, apply_js, nsteps):
    for i in range(nsteps):
        label = await pg.evaluate(f"App.x.wiz.{key}.steps[App.x.wiz.{key}.i].label")
        await pg.evaluate(apply_js, label)
        await pg.click(f'#{key}Wiz .wz-act')
        await pg.wait_for_function(f"!App.x.wiz.{key}.busy", timeout=90000)
        note = await pg.evaluate(f"App.x.wiz.{key}.note")
        if note: print('  note:', note)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox','--autoplay-policy=no-user-gesture-required'])
        pg = await b.new_page(viewport={'width': 1600, 'height': 1000}, accept_downloads=True)
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: m.type=='error' and errs.append(m.text))
        pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        await pg.add_init_script(INIT)
        await pg.add_init_script(TEST_HOOK)
        await pg.goto(URL)
        # ---------- audio + star calibration in demo
        await pg.click('#btnAudio'); await pg.click('#btnDemo')
        await pg.click('nav button[data-tab=calibrate]'); await pg.click('#btnCalStart')
        for i in range(7):
            await pg.click('#btnCalAction'); await pg.wait_for_function('!App.wiz || !App.wiz.busy', timeout=30000)
        await pg.click('nav button[data-tab=collimate]'); await pg.wait_for_timeout(6500)
        print('spoken:', await pg.evaluate('__spoken'))
        # ---------- lock check (locks shift collimation by 3 %)
        await pg.click('#btnLockStart')
        await pg.click('#lockWiz .wz-act'); await pg.wait_for_function('!App.x.wiz.lock.busy', timeout=60000)
        await pg.evaluate('App.demo.off[0]+=0.03')
        await pg.click('#lockWiz .wz-act'); await pg.wait_for_function('!App.x.wiz.lock.busy', timeout=60000)
        print('lock result:', await pg.inner_text('#lockWiz .stepcard'))
        await pg.screenshot(path=OUT/'e1_lock.png', full_page=True)
        await pg.evaluate('window.__cal = App.cal'); await pg.click('#btnDemo'); await pg.evaluate('App.cal = window.__cal')
        # ---------- drift: offset grows with altitude (mirror flop)
        await pg.evaluate('''() => { for (let i=0;i<40;i++){ const alt=25+i*1.2, sh=0.002*(alt-25);
            const im=Core.synthDonut({offset:[(0.01+sh)*40, -0.005*40], seed:i+100}); im.hdr={CENTALT:alt, FOCTEMP: 8-i*0.05}; App.handleFrame(im, 'd'+i+'.fits'); } }''')
        await pg.wait_for_timeout(1200)
        print('drift:', (await pg.inner_text('#driftSummary')).replace('\n',' | '))
        await pg.screenshot(path=OUT/'e2_drift.png', full_page=True)
        # ---------- rotation: calibration at 0 deg, camera now at 90 deg
        await pg.evaluate("App.cal.rot = 0; App.settings.camAngle='90'; App.hist=[]; for(let i=0;i<8;i++){const im=Core.synthDonut({offset:[2,0],seed:300+i}); App.handleFrame(im,'r'+i+'.fits');}")
        print('rotation note:', 'rotated 90' in await pg.inner_text('#advice'), '|', (await pg.inner_text('#advice')).replace('\n',' / ')[-80:])
        await pg.evaluate("App.settings.camAngle=''")
        # ---------- focused field: coma + tilt with simulated scope
        await pg.click('nav button[data-tab=field]')
        await pg.evaluate('''() => {
          const mk=(g,r)=>{const a=[90,210,330].map(x=>x*Math.PI/180+r);return [a.map(x=>g*Math.cos(x)),a.map(x=>g*Math.sin(x))];};
          window.sim={c:[0.22,-0.12], t:[0.12,-0.06], Jc:mk(0.9,0.4), Jt:mk(0.4,1.1), n:0};
          window.simTimer=setInterval(()=>{ const im=Core.synthField({w:1280,h:720,n:350,coma:6,comaCentre:sim.c,tilt:2*sim.t[0],tiltY:2*sim.t[1],seed:++sim.n}); App.handleFrame(im,'field'+sim.n+'.fits'); }, 900);
        }''')
        await pg.click('#btnFieldLive'); await pg.wait_for_timeout(6000)
        print('coma before:', await pg.inner_text('#comaNum'), '|', await pg.inner_text('#comaVerdict'), '|', (await pg.inner_text('#tiltVerdict')))
        await pg.click('#btnComaCal')
        apply_coma = '''(label) => { const m=label.match(/Bolt ([ABC]): (turn and|turn back)/); if(!m) return; const i='ABC'.indexOf(m[1]); const t=App.settings.turn*(m[2]==='turn and'?1:-1);
            sim.c[0]+=sim.Jc[0][i]*t; sim.c[1]+=sim.Jc[1][i]*t; }'''
        await wiz_run(pg, 'coma', apply_coma, 7)
        print('comaCal ok:', await pg.evaluate("App.x.comaCal && App.x.comaCal.J.flat().every(isFinite)"))
        await pg.click('#btnComaReset'); await pg.wait_for_timeout(7000)
        print('coma advice:', (await pg.inner_text('#comaAdvice')).replace('\n',' / ')[:150])
        for k in range(4):
            r = await pg.evaluate('''() => { const X=App.x; if(!X.coma.length) return null; const m=[0,0]; X.coma.forEach(v=>{m[0]+=v[0];m[1]+=v[1]}); m[0]/=X.coma.length; m[1]/=X.coma.length;
                const p=Core.prescribe(X.comaCal.J,m,{gain:0.7}); p.combo.forEach(c=>{sim.c[0]+=sim.Jc[0][c.bolt]*c.turns; sim.c[1]+=sim.Jc[1][c.bolt]*c.turns;});
                X.coma=[]; X.comaLogged=false; return [Math.hypot(...m), Math.hypot(...sim.c)]; }''')
            print('  coma iter', k, r); await pg.wait_for_timeout(7000)
        print('coma final:', await pg.inner_text('#comaNum'), await pg.inner_text('#comaVerdict'))
        # tilt
        await pg.click('#btnTiltCal')
        apply_tilt = '''(label) => { const m=label.match(/Screw (\\d): (turn and|turn back)/); if(!m) return; const i=+m[1]-1; const t=App.settings.turn*(m[2]==='turn and'?1:-1);
            sim.t[0]+=sim.Jt[0][i]*t; sim.t[1]+=sim.Jt[1][i]*t; }'''
        await wiz_run(pg, 'tilt', apply_tilt, 7)
        await pg.wait_for_timeout(5000)
        print('tilt advice:', (await pg.inner_text('#tiltAdvice')).replace('\n',' / ')[:150])
        for k in range(3):
            r = await pg.evaluate('''() => { const X=App.x; const m=[0,0]; X.tilt.forEach(v=>{m[0]+=v[0];m[1]+=v[1]}); m[0]/=X.tilt.length; m[1]/=X.tilt.length;
                const p=Core.prescribe(X.tiltCal.J,m,{gain:0.7,maxTurn:0.5}); p.combo.forEach(c=>{sim.t[0]+=sim.Jt[0][c.bolt]*c.turns; sim.t[1]+=sim.Jt[1][c.bolt]*c.turns;});
                X.tilt=[]; return [Math.hypot(...m), Math.hypot(...sim.t)]; }''')
            print('  tilt iter', k, r); await pg.wait_for_timeout(6000)
        print('tilt final:', await pg.inner_text('#tiltNum'), await pg.inner_text('#tiltVerdict'))
        await pg.screenshot(path=OUT/'e3_field.png', full_page=True)
        await pg.evaluate('clearInterval(simTimer)'); await pg.click('#btnFieldLive')
        # ---------- NINA control (CORS and blind modes)
        files = {f'small{i}.fits': base64.b64encode((T/f'small{i}.fits').read_bytes()).decode() for i in range(4)}
        await pg.evaluate(FOLDER_MOCK, files)
        await pg.click('nav button[data-tab=setup]')
        await pg.click('#btnConnect'); await pg.wait_for_timeout(1200)
        await pg.evaluate("App.settings.donutExp=1")
        for mode in ['cors', 'blind']:
            log = f'/tmp/nina_{mode}.log'; open(log,'w').close()
            srv = subprocess.Popen(['python3', str(T/'nina_mock.py'), mode, log]); time.sleep(0.8)
            await pg.evaluate('App.x.nina.mode=null')
            await pg.evaluate("showTab('setup')"); await pg.click('#btnNinaTest'); await pg.wait_for_timeout(800)
            print(f'[{mode}] test:', await pg.inner_text('#ninaStatus'))
            await pg.click('#btnNinaLoop')
            seen = 0; t0 = time.time()
            while seen < 3 and time.time() - t0 < 30:
                lines = open(log).read().splitlines()
                if len(lines) > seen:
                    seen = len(lines); i = seen % 4
                    await pg.wait_for_timeout(1100)  # exposure time
                    await pg.evaluate(f"__store['cap{mode}{seen}.fits'] = new File([__mk('small{i}.fits')], 'cap{mode}{seen}.fits', {{lastModified: Date.now()-1000}})")
                await asyncio.sleep(0.2)
            await pg.click('#btnNinaLoop'); await pg.wait_for_timeout(2500)
            print(f'[{mode}] captures:', len(open(log).read().splitlines()), 'params:', open(log).read().splitlines()[0], '| frames:', await pg.evaluate('App.frames'), '|', await pg.inner_text('#ninaStatus'))
            srv.terminate(); srv.wait()
        # ---------- history
        await pg.click('nav button[data-tab=history]'); await pg.wait_for_timeout(500)
        print('history types:', await pg.evaluate("Object.entries(App.x.history.reduce((a,e)=>(a[e.type]=(a[e.type]||0)+1,a),{}))"))
        async with pg.expect_download() as dl: await pg.click('#btnHistCsv')
        d = await dl.value; pth = await d.path(); print('csv lines:', len(open(pth).read().splitlines()))
        await pg.screenshot(path=OUT/'e4_history.png', full_page=True)
        await pg.click('#btnNight'); await pg.screenshot(path=OUT/'e5_night.png'); await pg.click('#btnNight')
        real = [e for e in errs if 'CORS' not in e and 'ERR_FAILED' not in e]
        print('ERRORS:', real); await b.close()
        assert not real, real
asyncio.run(main())
