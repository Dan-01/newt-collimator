"""Backup/restore round trip and diagnostic bundle contents."""
import asyncio, json, tarfile, io
from pathlib import Path
import numpy as np
from astropy.io import fits
from playwright.async_api import async_playwright
ROOT = Path(__file__).resolve().parents[1]
URL = (ROOT / "dist" / "Collimation-Assistant.html").resolve().as_uri()
HOOK = """(() => { const o = HTMLDialogElement.prototype.showModal; HTMLDialogElement.prototype.showModal = function () { o.call(this); if (this.id === 'dlgConfirm') setTimeout(() => document.getElementById('btnConfirmOk').click(), 50); }; })();"""
results = []
def check(name, ok, info=""): results.append(ok); print(("PASS " if ok else "FAIL ") + name, info)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
        ctx = await b.new_context(accept_downloads=True, viewport={"width": 1400, "height": 900})
        pg = await ctx.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.add_init_script(HOOK); await pg.goto(URL)
        ver = await pg.evaluate("Maint.APP_VERSION"); check("version stamped", "__" not in ver and len(ver) > 8, ver)
        # real (non-demo) data: feed frames with a header, store a calibration
        await pg.evaluate("""() => { App.cal = {J:[[0.1,-0.05,-0.05],[0,0.087,-0.087]], turn:0.125, date:Date.now()}; localStorage.setItem('collim.cal', JSON.stringify(App.cal));
            for (let i=0;i<5;i++){ const im=Core.synthDonut({offset:[2,-1],seed:i+1}); im.hdr={CENTALT:41.5, FOCTEMP:6.2, OBJECT:'Vega'}; App.handleFrame(im,'vega_'+i+'.fits'); } }""")
        await pg.evaluate("showTab('history')")
        async with pg.expect_download() as d: await pg.click("#btnDiag")
        dl = await d.value; data = Path(await dl.path()).read_bytes()
        tf = tarfile.open(fileobj=io.BytesIO(data)); names = tf.getnames()
        check("bundle has diagnostics + 3 frames", "diagnostics.json" in names and sum(n.startswith("frames/") for n in names) == 3, names)
        diag = json.loads(tf.extractfile("diagnostics.json").read())
        check("diagnostics content", diag["calibrations"]["star"]["turn"] == 0.125 and diag["lastDonut"]["ok"] and diag["app"] == ver)
        fr = [n for n in names if n.startswith("frames/")][0]
        hdu = fits.open(io.BytesIO(tf.extractfile(fr).read()))[0]
        orig = await pg.evaluate("Array.from(App.frameRing.donut[0].img.data.slice(1000,1010)).map(Math.round)")
        check("FITS readable by astropy, header kept", hdu.data.shape == (480, 640) and hdu.header.get("OBJECT") == "Vega" and abs(hdu.header.get("CENTALT") - 41.5) < 1e-6)
        check("pixel values round-trip", np.allclose(hdu.data.ravel()[1000:1010], orig, atol=1), (list(hdu.data.ravel()[1000:1010]), orig))
        # bundle frames replay through the app's own FITS reader
        r = await pg.evaluate("(bytes) => { const u = new Uint8Array(bytes); const im = Core.parseFITS(u.buffer); const res = Core.analyseDonut(im); return [res.ok, res.dx, res.dy]; }", list(tf.extractfile(fr).read()))
        check("bundle frame re-analyses identically", r[0] and abs(r[1] - 2) < 0.6 and abs(r[2] + 1) < 0.6, r)
        # backup -> wipe -> restore
        async with pg.expect_download() as d: await pg.click("#btnBackup")
        backup = Path(await (await d.value).path())
        check("backup lists stored keys", "collim.cal" in json.loads(backup.read_text())["storage"])
        await pg.evaluate("localStorage.clear()"); await pg.reload()
        check("wiped", await pg.evaluate("localStorage.getItem('collim.cal')") is None)
        await pg.evaluate("showTab('history')")
        async with pg.expect_event("load"): await pg.set_input_files("#fileRestore", str(backup))
        await pg.wait_for_timeout(500)
        check("restored after reload", await pg.evaluate("!!(App.cal && App.cal.turn === 0.125)"), await pg.evaluate("localStorage.getItem('collim.cal')"))
        # demo never leaks into a backup
        await pg.click("#btnDemo"); await pg.wait_for_timeout(1500)
        await pg.evaluate("App.cal = {J:[[9,9,9],[9,9,9]],turn:1,date:1}; localStorage.getItem('x')")
        await pg.evaluate("showTab('history')")
        async with pg.expect_download() as d: await pg.click("#btnBackup")
        bk2 = json.loads(Path(await (await d.value).path()).read_text())
        check("demo calibration not in backup", json.loads(bk2["storage"]["collim.cal"])["turn"] == 0.125)
        check("no page errors", not errs, errs)
        await b.close()
    print(f"{sum(results)}/{len(results)} passed")
asyncio.run(main())
import sys as _sys
_failed = [r for r in globals().get("results", []) if (r is False) or (isinstance(r, tuple) and not r[-1])]
_sys.exit(1 if _failed else 0)
