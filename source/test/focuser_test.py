"""Playwright test for the focuser module (src/focuser.js + src/focuser.html) against test/focuser_mock.py.
Builds a temporary copy of the app with the focuser code inlined (the main build doesn't include it yet)."""
import asyncio, subprocess, sys, time, tempfile
from pathlib import Path
from playwright.async_api import async_playwright
TEST_HOOK = """
(() => {
  const orig = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { orig.call(this); if (this.id === 'dlgConfirm') setTimeout(() => document.getElementById('btnConfirmOk').click(), 50); };
  document.addEventListener('DOMContentLoaded', () => document.querySelectorAll('details').forEach((d) => (d.open = true)));
})();
"""


ROOT = Path(__file__).resolve().parents[1]
T = ROOT / "test"
LOG = "/tmp/focuser_mock.log"


def build_temp():
    """The focuser module is now part of the normal build: test the built single file."""
    return (ROOT / "dist" / "Collimation-Assistant.html").resolve().as_uri()


FEED = """() => {
  window.__feed = setInterval(async () => {
    try {
      const j = await (await fetch('http://localhost:1888/v2/api/equipment/focuser/info', {cache:'no-store'})).json();
      const d = Math.abs(j.Response.Position - 10000), R = Math.max(4, d / 7.5);   // 300 steps -> 40 px radius
      const im = Core.synthDonut({w: 640, h: 480, R, offset: [0, 0], seed: Math.floor(Math.random()*1e6)});
      App.handleFrame(im, 'feed.fits');
    } catch (e) {}
  }, 500);
}"""

results = []
def check(cond, msg):
    results.append(bool(cond)); print(("PASS " if cond else "FAIL ") + msg)


async def wiz_step(pg):
    await pg.click("#focWiz .wz-act")
    await pg.wait_for_function("!App.x.wiz.focus.busy", timeout=120000)
    return await pg.evaluate("App.x.wiz.focus.note")


async def main():
    open(LOG, "w").close()
    url = build_temp()
    srv = subprocess.Popen([sys.executable, str(T / "focuser_mock.py"), "cors", LOG]); time.sleep(0.8)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
            pg = await b.new_page(viewport={"width": 1600, "height": 1000})
            errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.add_init_script(TEST_HOOK)
            await pg.goto(url)
            await pg.evaluate("App.settings.defocusSteps = 600; App.settings.refocusAF = 0; localStorage.clear()")
            await pg.evaluate(FEED)

            await pg.click("#btnFocRead"); await pg.wait_for_timeout(800)
            check(await pg.inner_text("#focPos") == "10000", "read focuser position")

            await pg.click("#btnFocDefocus"); await pg.wait_for_function("!App.focus.busy", timeout=30000)
            check(await pg.evaluate("App.focus.pos") == 10600, "defocus moved out 600 steps")
            check(await pg.evaluate("App.focus.focusPos") == 10000, "in-focus position remembered")
            await pg.wait_for_timeout(2500)
            sugg = await pg.inner_text("#focSuggest"); print("   suggestion:", sugg)
            import re
            m = re.search(r"Suggested defocus: (\d+) steps", sugg)
            check(m and 270 <= int(m.group(1)) <= 330, "big donut (R=80) -> suggests ~300 steps")
            await pg.click("#btnFocAdjust"); await pg.wait_for_function("!App.focus.busy", timeout=30000); await pg.wait_for_timeout(2500)
            pos = await pg.evaluate("App.focus.pos")
            check(abs(pos - 10300) <= 15, f"applied suggestion -> position {pos}")
            check("good" in (await pg.inner_text("#focSuggest")), "donut size now reported good")

            await pg.click("#btnFocReturn"); await pg.wait_for_function("!App.focus.busy", timeout=30000)
            check(await pg.evaluate("App.focus.pos") == 10000, "returned to remembered focus")

            # ---- full guided sequence, with NINA autofocus after refocus
            await pg.evaluate("App.settings.refocusAF = 1")
            await pg.click("#btnFocSeq"); await pg.wait_for_timeout(300)
            n1 = await wiz_step(pg); check(not n1 and abs(await pg.evaluate("App.focus.pos") - 10300) <= 15, f"sequence: defocus ({n1})")
            n2 = await wiz_step(pg); check(not n2, f"sequence: donut check ({n2})")
            await pg.wait_for_timeout(6000)   # let the collimation average fill (feed sends concentric donuts)
            n3 = await wiz_step(pg); check(not n3, f"sequence: collimation accepted ({n3})")
            n4 = await wiz_step(pg); check(not n4 and await pg.evaluate("App.focus.pos") == 10003, f"sequence: refocus + autofocus -> {await pg.evaluate('App.focus.pos')} ({n4})")
            check(await pg.evaluate("App.focus.focusPos") == 10003, "autofocus result remembered as focus")
            n5 = await wiz_step(pg); check(not n5 and await pg.evaluate("App.fieldLive"), "sequence: field check switched to Live")
            log = open(LOG).read()
            check('"autofocus": true' in log, "autofocus endpoint called")
            check(not errs, f"no page errors {errs}")
            await pg.screenshot(path="/tmp/focuser_test.png", full_page=True)
            await b.close()
    finally:
        srv.terminate(); srv.wait()
    print(f"{sum(results)}/{len(results)} passed")
    sys.exit(0 if all(results) else 1)


asyncio.run(main())
