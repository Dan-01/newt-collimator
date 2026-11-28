const C = require('../src/core.js'); const fs = require('fs');
let fail = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };
// FITS
if (fs.existsSync(__dirname + '/d16.fits')) {
const buf = fs.readFileSync(__dirname + '/d16.fits'); const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
const im = C.parseFITS(ab); const r0 = C.analyseDonut(im);
ok(r0.ok && Math.abs(r0.dx - 3) < 0.6 && Math.abs(r0.dy + 2) < 0.6, `FITS uint16 donut dx=${r0.dx?.toFixed(2)} dy=${r0.dy?.toFixed(2)} (${r0.message})`);
}
// donuts
for (const off of [[0,0],[3,0],[0,-4],[2.5,2.5],[-5,1]]) {
  const r = C.analyseDonut(C.synthDonut({ offset: off, seed: 3 }));
  ok(r.ok && Math.abs(r.dx - off[0]) < 0.6 && Math.abs(r.dy - off[1]) < 0.6, `donut ${off} -> ${r.dx?.toFixed(2)},${r.dy?.toFixed(2)} ${r.message}`);
}
// big frame (ATR585M size) timing
let t = Date.now(); const big = C.synthDonut({ w: 3840, h: 2160, R: 45, offset: [2, 1], cx: 1900, cy: 1100 });
t = Date.now(); const rb = C.analyseDonut(big);
ok(rb.ok && Math.abs(rb.dx - 2) < 0.7, `4K frame dx=${rb.dx?.toFixed(2)} dy=${rb.dy?.toFixed(2)} in ${Date.now() - t} ms`);
ok(!C.analyseDonut(C.synthDonut({ R: 4 })).ok, 'tiny star rejected');
// field
for (const f of [2.6, 4.0]) {
  const st = C.measureStars(C.synthField({ fwhm: f }));
  const med = C.percentileOf(st.map(s => s.fwhm), 50), me = C.percentileOf(st.map(s => s.ecc), 50);
  ok(Math.abs(med - f) / f < 0.05, `field fwhm ${f} -> ${med.toFixed(2)} ecc ${me.toFixed(2)} n=${st.length}`);
}
const tf = (o, test, label) => { const im = C.synthField(o); const t0 = Date.now(); const rep = C.analyseField(C.measureStars(im), im.w, im.h); ok(test(rep), `${label}: tilt ${rep.tiltPct?.toFixed(0)} radial ${rep.radial?.toFixed(2)} ${Date.now()-t0}ms | ${rep.diagnosis.join(' ')}`); };
tf({ tilt: 0.6 }, r => r.tiltPct > 15, 'tilt');
tf({ radial: 0.8 }, r => r.radial > 0.4, 'radial');
tf({ radial: -0.8 }, r => r.radial < -0.4, 'tangential');
tf({}, r => r.tiltPct < 15 && !(Math.abs(r.radial) >= 0.4), 'clean');
// calibration loop
const ang = [90, 210, 330].map(a => (a * Math.PI) / 180 + 0.3);
const Jt = [ang.map(a => 0.15 * Math.cos(a)), ang.map(a => 0.15 * Math.sin(a))];
let s = [0.08, -0.05];
for (let i = 0; i < 6; i++) { const p = C.prescribe(Jt, s); const tt = [0,0,0]; p.combo.forEach(c => tt[c.bolt] = c.turns); s = [s[0] + Jt[0].reduce((a, j, k) => a + j * tt[k], 0), s[1] + Jt[1].reduce((a, j, k) => a + j * tt[k], 0)]; }
ok(Math.hypot(...s) < 0.02, 'calibration loop converges ' + Math.hypot(...s).toFixed(4));
console.log(C.fmtTurn(0.1875), '|', C.fmtTurn(-0.5), '|', C.fmtTurn(1.25));
// secondary
if (fs.existsSync(__dirname + '/photo.raw')) {
const raw = fs.readFileSync(__dirname + '/photo.raw'); const g = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
const sr = C.analyseSecondary({ w: 360, h: 480, data: Float32Array.from(g) });
ok(sr.ok && sr.primary.r / sr.outer.r > 0.4 && sr.primary.r / sr.outer.r < 0.7, `secondary: P/O ${sr.primaryVsOuterPct?.toFixed(1)}% S/P ${sr.shadowVsPrimaryPct?.toFixed(1)}% radii ${sr.outer?.r.toFixed(0)} ${sr.primary?.r.toFixed(0)} ${sr.shadow?.r.toFixed(0)}`);
}
process.exit(fail ? 1 : 0);
