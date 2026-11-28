import asyncio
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
JS_FOLLOW = '''(key) => { const D=Day.D, h=D.hist; if(!h.length) return null;
  const m=[0,0]; h.forEach(v=>{m[0]+=v[key][0];m[1]+=v[key][1]}); m[0]/=h.length; m[1]/=h.length;
  const ref = D.ref ? D.ref[key] : [0,0]; const e=[m[0]-ref[0], m[1]-ref[1]];
  const rx = Core.prescribe(D.cal[key].J, e, {gain:0.7, maxTurn: key==='sec'?0.25:0.5});
  rx.combo.forEach(c => Day.simTurn(key, c.bolt, c.turns));
  D.hist=[]; return Math.hypot(...e); }'''
async def run_wizard(pg):
    for i in range(7):
        await pg.click('#btnDayCalAction')
        await pg.wait_for_function('!Day.D.wiz || !Day.D.wiz.busy', timeout=30000)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream'])
        pg = await b.new_page(viewport={'width': 1600, 'height': 1000})
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: m.type=='error' and errs.append(m.text))
        pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        await pg.add_init_script(TEST_HOOK)
        await pg.goto(URL)
        await pg.click('nav button[data-tab=secondary]'); await pg.wait_for_timeout(500)
        # real fake webcam works?
        await pg.click('#btnDayCam'); await pg.wait_for_timeout(2500)
        print('webcam frame:', await pg.evaluate('Day.D.last && Day.D.last.name'), '| opts:', await pg.evaluate("[...document.querySelectorAll('#daySource option')].map(o=>o.textContent)"))
        await pg.click('#btnDayCam')
        await pg.select_option('#daySource', '__sim'); await pg.click('#btnDayCam'); await pg.wait_for_timeout(6000)
        await pg.screenshot(path=OUT/'d1_uncal.png', full_page=True)
        # secondary calibration + follow
        await pg.click('#btnDayCalSec'); await run_wizard(pg)
        print('calSec ok:', await pg.evaluate("Day.D.cal.sec && Day.D.cal.sec.J.flat().every(isFinite)"))
        await pg.wait_for_timeout(6000)
        print('sec advice:', (await pg.inner_text('#daySecAdvice')).replace('\n',' / ')[:200])
        for k in range(4):
            e = await pg.evaluate(JS_FOLLOW, 'sec'); print('sec iter', k, 'err %.3f' % e, 'true', await pg.evaluate('Day.D.sim.sec.map(x=>x.toFixed(3))'))
            await pg.wait_for_timeout(5500)
        print('sec verdict:', await pg.inner_text('#daySecVerdict'))
        # pretend a star test just confirmed excellent: save reference
        await pg.click('#btnDayRef'); await pg.wait_for_timeout(500)
        print('ref:', await pg.evaluate('JSON.stringify(Day.D.ref)'))
        # primary drifts, then daytime primary calibration and correction
        await pg.evaluate("Day.simTurn('pri', 0, 0.3); Day.simTurn('pri', 2, -0.2); Day.D.hist=[]")
        await pg.wait_for_timeout(5500)
        print('pri drifted verdict:', await pg.inner_text('#dayPriVerdict'), await pg.inner_text('#dayPriNum'))
        await pg.click('#btnDayCalPri'); await run_wizard(pg); await pg.wait_for_timeout(5500)
        print('pri advice:', (await pg.inner_text('#dayPriAdvice')).replace('\n',' / '))
        for k in range(4):
            e = await pg.evaluate(JS_FOLLOW, 'pri'); print('pri iter', k, 'err %.3f' % e)
            await pg.wait_for_timeout(5500)
        print('final:', await pg.inner_text('#daySecVerdict'), '|', await pg.inner_text('#dayPriVerdict'))
        await pg.screenshot(path=OUT/'d2_done.png', full_page=True)
        # photo still works
        await pg.click('#btnDayCam')
        photo = T / 'focuser_view.jpg'
        if photo.exists(): await pg.set_input_files('#fileSec', str(photo)); await pg.wait_for_timeout(1500)
        await pg.screenshot(path=OUT/'d3_photo.png')
        print('ERRORS:', errs); await b.close()
        assert not errs, errs
asyncio.run(main())
