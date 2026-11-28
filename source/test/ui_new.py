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

T=Path(__file__).parent; URL=(T.parent/'dist/Collimation-Assistant.html').resolve().as_uri()
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
        pg=await b.new_page(viewport={'width':1600,'height':1000}); errs=[]
        pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: m.type=='error' and errs.append(m.text))
        await pg.add_init_script(TEST_HOOK)
        await pg.goto(URL)
        await pg.click('#btnDemo'); await pg.wait_for_timeout(9000)
        print('demo:', await pg.inner_text('#bigNum'), '|', await pg.inner_text('#frameInfo'))
        await pg.click('#btnDemo')
        # very poor seeing around a small real offset -> should refuse to prescribe
        await pg.evaluate('''() => { App.hist=[]; App.recent=[]; App.cal={J:[[0.1,-0.05,-0.05],[0,0.087,-0.087]],turn:0.125,date:Date.now()};
            const g=()=>Core.gauss(Math.random); for(let i=0;i<30;i++){ const im=Core.synthDonut({offset:[(0.025+0.05*g())*40,(0.05*g())*40],seed:500+i}); App.handleFrame(im,'s'+i+'.fits'); } }''')
        print('noisy:', await pg.inner_text('#bigNum'), '|', (await pg.inner_text('#advice'))[:60], '|', await pg.inner_text('#frameInfo'))
        # steady seeing, same offset -> instruction
        await pg.evaluate('''() => { App.hist=[]; App.recent=[]; const g=()=>Core.gauss(Math.random); for(let i=0;i<12;i++){ const im=Core.synthDonut({offset:[(0.04+0.004*g())*40,(0.004*g())*40],seed:600+i}); App.handleFrame(im,'q'+i+'.fits'); } }''')
        print('steady:', await pg.inner_text('#bigNum'), '|', (await pg.inner_text('#advice'))[:50])
        # pinched optics: triangular donut, centred
        await pg.evaluate('''() => { App.hist=[]; for(let i=0;i<10;i++){ const im=Core.synthDonut({offset:[0.5,0.3],tri:0.05,triAngle:0.4,seed:700+i}); App.handleFrame(im,'t'+i+'.fits'); } }''')
        await pg.evaluate("showTab('collimate')")
        print('shape note:', await pg.is_visible('#shapeNote'), (await pg.inner_text('#shapeNote'))[:70])
        await pg.evaluate('''() => { App.hist=[]; for(let i=0;i<10;i++){ const im=Core.synthDonut({offset:[0.5,0.3],seed:800+i}); App.handleFrame(im,'c'+i+'.fits'); } }''')
        print('clean shape note visible:', await pg.is_visible('#shapeNote'))
        await pg.screenshot(path='/tmp/shots/n1_shape.png')
        # replay
        await pg.evaluate("App.frames=0")
        await pg.set_input_files('#fileReplay', [str(T/f'small{i}.fits') for i in range(4)])
        await pg.wait_for_timeout(4000)
        print('replay:', await pg.inner_text('#replayText'), '| frames', await pg.evaluate('App.frames'), '|', await pg.inner_text('#statusText'))
        print('ERRORS', errs); await b.close()
        assert not errs, errs
asyncio.run(main())
