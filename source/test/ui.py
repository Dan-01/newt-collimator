import asyncio, base64, sys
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

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        pg = await b.new_page(viewport={'width': 1600, 'height': 1000})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: m.type == 'error' and errs.append(m.text))
        await pg.add_init_script(TEST_HOOK)
        await pg.goto(URL)
        # --- demo + calibration
        await pg.click('#btnDemo'); await pg.wait_for_timeout(7000)
        await pg.screenshot(path=OUT/'1_demo_uncal.png')
        await pg.click('nav button[data-tab=calibrate]'); await pg.click('#btnCalStart')
        for i in range(7):
            await pg.click('#btnCalAction')
            await pg.wait_for_function('!App.wiz || !App.wiz.busy', timeout=30000)
            if i == 2: await pg.screenshot(path=OUT/'2_calib.png')
        await pg.screenshot(path=OUT/'3_calib_done.png')
        await pg.click('nav button[data-tab=collimate]'); await pg.wait_for_timeout(6500)
        await pg.screenshot(path=OUT/'4_advice.png')
        # follow the advice a few times
        for k in range(5):
            r = await pg.evaluate('''() => { const m=[0,0]; App.hist.forEach(p=>{m[0]+=p[0];m[1]+=p[1]}); m[0]/=App.hist.length; m[1]/=App.hist.length;
               const pr = Core.prescribe(App.cal.J, m, {gain: App.settings.gain});
               pr.combo.forEach(c => { App.demo.off[0]+=App.demo.J[0][c.bolt]*c.turns; App.demo.off[1]+=App.demo.J[1][c.bolt]*c.turns; });
               document.getElementById('btnAdjusted').click(); return [Math.hypot(...m), Math.hypot(...App.demo.off)]; }''')
            print('iter', k, 'measured %.3f true-after %.3f' % tuple(r)); last_err = r[1]
            await pg.wait_for_timeout(6500)
        await pg.screenshot(path=OUT/'5_converged.png')
        print('advice:', (await pg.inner_text('#advice'))[:120].replace('\n',' '))
        # --- night mode
        await pg.click('#btnNight'); await pg.screenshot(path=OUT/'6_night.png'); await pg.click('#btnNight')
        await pg.click('#btnDemo')
        # --- mocked NINA folder
        files = {f'live{i}.fits': base64.b64encode((T/f'live{i}.fits').read_bytes()).decode() for i in range(3)}
        await pg.evaluate('''async (files) => {
          const mk = (n) => { const bin = atob(files[n]); const u = new Uint8Array(bin.length); for (let i=0;i<u.length;i++) u[i]=bin.charCodeAt(i); return u; };
          const store = {};
          const snap = {kind:'directory', name:'SNAPSHOT', async *entries(){ for (const [n,f] of Object.entries(store)) yield [n,{kind:'file', getFile: async()=>f}]; }};
          const root = {kind:'directory', name:'2026-11-28', async *entries(){ yield ['SNAPSHOT', snap]; yield ['notes.txt',{kind:'file',getFile:async()=>new File(['x'],'notes.txt')}]; }};
          store['old.fits'] = new File([mk('live0.fits')], 'old.fits', {lastModified: Date.now()-60000});
          window.__store = store; window.__mk = mk;
          window.showDirectoryPicker = async () => root;
        }''', files)
        await pg.click('#btnConnect'); await pg.wait_for_timeout(1500)
        for i in range(3):
            await pg.evaluate(f"() => {{ __store['f{i}.fits'] = new File([__mk('live{i}.fits')], 'f{i}.fits', {{lastModified: Date.now()-1000}}); }}")
            await pg.wait_for_timeout(1800)
        print('status:', await pg.inner_text('#statusText'), '| frames', await pg.evaluate('App.frames'), '| info', await pg.inner_text('#frameInfo'))
        await pg.screenshot(path=OUT/'7_live_folder.png')
        # --- field
        await pg.click('nav button[data-tab=field]')
        await pg.set_input_files('#fileField', str(T/'field_tilt.fits'))
        await pg.wait_for_function("document.getElementById('fieldDiag').children.length>0", timeout=60000)
        print('field:', await pg.inner_text('#fieldSummary'), '|', await pg.inner_text('#fieldDiag'))
        await pg.screenshot(path=OUT/'8_field.png')
        print('ERRORS:', errs)
        await b.close()
asyncio.run(main())
