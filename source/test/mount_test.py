"""End-to-end test of mount recentring against test/mount_mock.py (run: python3 test/mount_test.py)."""
import asyncio, json, math, subprocess, sys, tempfile, time, urllib.request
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
PORT = 18888  # avoid clashing with other NINA mocks on 1888

def build():
    """The mount module is now part of the normal build: test the built single file."""
    return (ROOT / "dist" / "Collimation-Assistant.html").resolve()

def pos(set_=None):
    u = f"http://127.0.0.1:{PORT}/__pos" + (f"?set={set_[0]},{set_[1]}" if set_ else "")
    return json.loads(urllib.request.urlopen(u).read())["pos"]

FEED = """() => { window.__feed = setInterval(async () => {
  const p = (await (await fetch('http://127.0.0.1:%PORT%/__pos')).json()).pos;
  const im = Core.synthDonut({w:800, h:600, R:30, cx:400+p[0], cy:300+p[1], offset:[0.5,0.5], seed:(window.__n=(window.__n||0)+1)});
  App.handleFrame(im, 'm'+__n+'.fits'); }, 400); }"""

async def run(mode, results):
    srv = subprocess.Popen([sys.executable, str(ROOT / "test/mount_mock.py"), mode, "150", "-90", str(PORT)]); time.sleep(1.0)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
            pg = await b.new_page(viewport={"width": 1600, "height": 1000}); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            pg.on("dialog", lambda d: asyncio.ensure_future(d.accept()))
            await pg.add_init_script(TEST_HOOK)
            await pg.goto(build().as_uri())
            await pg.evaluate("App.settings.ninaHost='127.0.0.1'; App.settings.ninaPort=%d;" % PORT + " App.settings.mountSettleMs=3200;")
            await pg.evaluate(FEED.replace("%PORT%", str(PORT))); await pg.click("nav button[data-tab=calibrate]"); await pg.wait_for_timeout(1500)
            # 1. calibration
            await pg.evaluate("showTab('setup')"); await pg.click("#btnMountCal"); await pg.wait_for_timeout(400); await pg.wait_for_function("!Mount.M.busy", timeout=120000)
            J = await pg.evaluate("Mount.M.cal && Mount.M.cal.J"); st = await pg.inner_text("#mountStatus")
            K, r = 1500, math.radians(30)
            Jt = [[K * math.cos(r), K * math.sin(r)], [K * math.sin(r), -K * math.cos(r)]]
            print(f"[{mode}] calibration:", st.replace("\n", " "))
            print(f"[{mode}] J measured {J}\n[{mode}] J true(no overrun) {[[round(v) for v in row] for row in Jt]}")
            results.append(("calibrated", J is not None))
            # 2. manual recentre from far off-centre
            pos((180, -120)); await pg.wait_for_timeout(1500)
            await pg.evaluate("showTab('setup')"); await pg.click("#btnMountRecentre"); await pg.wait_for_function("!Mount.M.busy", timeout=120000)
            p_ = pos(); frac = math.hypot(p_[0] / 800, p_[1] / 600)
            print(f"[{mode}] recentre: final offset {p_[0]:.0f},{p_[1]:.0f} px ({frac*100:.1f}% ) |", (await pg.inner_text("#mountStatus")).replace("\n", " "))
            results.append((f"{mode} recentre <10%", frac < 0.1))
            # 3. auto-recentre blocked during a calibration measurement
            await pg.evaluate("App.collector = {need: 99, vals: [], tries: 0, resolve(){}, reject(){}}")
            await pg.evaluate("showTab('setup')"); await pg.click("#btnMountAuto"); pos((-160, 110)); await pg.wait_for_timeout(6000)
            p_ = pos(); blocked = math.hypot(p_[0] / 800, p_[1] / 600) > 0.2
            print(f"[{mode}] auto while collecting: offset {p_[0]:.0f},{p_[1]:.0f} (should stay put) -> {'OK' if blocked else 'MOVED'}")
            results.append((f"{mode} auto respects collector", blocked))
            # 4. auto-recentre after collection ends
            await pg.evaluate("App.collector = null"); await pg.wait_for_timeout(1500)
            await pg.wait_for_function("!Mount.M.busy", timeout=120000); await pg.wait_for_timeout(500)
            await pg.wait_for_function("!Mount.M.busy", timeout=120000)
            p_ = pos(); frac = math.hypot(p_[0] / 800, p_[1] / 600)
            print(f"[{mode}] auto recentre: final {p_[0]:.0f},{p_[1]:.0f} ({frac*100:.1f}%)")
            results.append((f"{mode} auto recentre <10%", frac < 0.1))
            # 5. stop button aborts
            await pg.evaluate("showTab('setup')"); await pg.click("#btnMountAuto"); pos((200, 150)); await pg.wait_for_timeout(800)
            await pg.evaluate("showTab('setup')"); await pg.click("#btnMountRecentre"); await pg.wait_for_timeout(700); await pg.evaluate("showTab('setup')"); await pg.click("#btnMountStop")
            await pg.wait_for_function("!Mount.M.busy", timeout=60000)
            print(f"[{mode}] after Stop:", (await pg.inner_text("#mountStatus")).replace("\n", " "))
            print(f"[{mode}] page errors:", errs); results.append((f"{mode} no page errors", not errs))
            await pg.screenshot(path=f"/tmp/mount_{mode}.png")
            await b.close()
    finally:
        srv.terminate(); srv.wait()

async def main():
    res = []
    for mode in ("honour_stop", "ignore_stop"):
        await run(mode, res)
    print("\nRESULTS"); [print(("PASS " if ok else "FAIL ") + name) for name, ok in res]
    sys.exit(0 if all(ok for _, ok in res) else 1)

asyncio.run(main())
