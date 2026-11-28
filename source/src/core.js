/* Collimation Assistant - analysis core (no DOM). Works in browsers and Node. */
const Core = (() => {
  "use strict";

  // ------------------------------------------------------------------ FITS
  function parseFITS(buf) {
    const u8 = new Uint8Array(buf);
    const hdr = {};
    let off = 0, done = false;
    while (!done) {
      if (off + 2880 > u8.length) throw new Error("Truncated FITS header");
      for (let i = 0; i < 36; i++) {
        let card = "";
        for (let k = 0; k < 80; k++) card += String.fromCharCode(u8[off + i * 80 + k]);
        const key = card.slice(0, 8).trim();
        if (key === "END") { done = true; break; }
        if (card[8] === "=") {
          let v = card.slice(10).trim();
          if (v.startsWith("'")) hdr[key] = v.slice(1, v.indexOf("'", 1)).trim();
          else { const n = Number(v.split("/")[0].trim()); hdr[key] = isNaN(n) ? v.split("/")[0].trim() : n; }
        }
      }
      off += 2880;
    }
    const bitpix = hdr.BITPIX, w = hdr.NAXIS1, h = hdr.NAXIS2;
    if (!w || !h) throw new Error("FITS has no 2-D image");
    const bscale = hdr.BSCALE ?? 1, bzero = hdr.BZERO ?? 0;
    const bpp = Math.abs(bitpix) / 8, n = w * h;
    if (off + n * bpp > u8.length) throw new Error("Truncated FITS data (file still being written?)");
    const dv = new DataView(buf, off);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let v;
      switch (bitpix) {
        case 8: v = dv.getUint8(i); break;
        case 16: v = dv.getInt16(i * 2, false); break;
        case 32: v = dv.getInt32(i * 4, false); break;
        case -32: v = dv.getFloat32(i * 4, false); break;
        case -64: v = dv.getFloat64(i * 8, false); break;
        default: throw new Error("Unsupported BITPIX " + bitpix);
      }
      out[i] = v * bscale + bzero;
    }
    return { w, h, data: out, hdr };
  }

  // ------------------------------------------------------------------ stats
  function percentileOf(arr, p) {
    if (!arr.length) return NaN;
    const a = Float32Array.from(arr).sort();
    const idx = Math.min(a.length - 1, Math.max(0, Math.round((p / 100) * (a.length - 1))));
    return a[idx];
  }
  function sampleStats(data, maxSamples = 200000) {
    const step = Math.max(1, Math.floor(data.length / maxSamples));
    const s = new Float32Array(Math.ceil(data.length / step));
    let k = 0;
    for (let i = 0; i < data.length; i += step) s[k++] = data[i];
    const a = s.subarray(0, k).sort();
    const med = a[k >> 1];
    const dev = new Float32Array(k);
    for (let i = 0; i < k; i++) dev[i] = Math.abs(a[i] - med);
    dev.sort();
    return { bg: med, sigma: Math.max(1.4826 * dev[k >> 1], 1e-6), sorted: a };
  }
  function otsu(values, bins = 256) {
    let lo = Infinity, hi = -Infinity;
    for (const v of values) { if (v < lo) lo = v; if (v > hi) hi = v; }
    if (hi <= lo) return lo;
    const hist = new Float64Array(bins), bw = (hi - lo) / bins;
    for (const v of values) hist[Math.min(bins - 1, Math.floor((v - lo) / bw))]++;
    let total = 0, sumAll = 0;
    for (let i = 0; i < bins; i++) { total += hist[i]; sumAll += hist[i] * (lo + (i + 0.5) * bw); }
    let w0 = 0, s0 = 0, best = -1, bestT = lo;
    for (let i = 0; i < bins; i++) {
      w0 += hist[i]; s0 += hist[i] * (lo + (i + 0.5) * bw);
      const w1 = total - w0;
      if (!w0 || !w1) continue;
      const m0 = s0 / w0, m1 = (sumAll - s0) / w1;
      const b = w0 * w1 * (m0 - m1) ** 2;
      if (b > best) { best = b; bestT = lo + (i + 0.5) * bw; }
    }
    return bestT;
  }

  // ------------------------------------------------------------------ filters / morphology
  function blur(data, w, h, sigma) {
    const r = Math.max(1, Math.ceil(3 * sigma));
    const k = new Float32Array(2 * r + 1);
    let s = 0;
    for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-0.5 * (i / sigma) ** 2); s += k[i + r]; }
    for (let i = 0; i < k.length; i++) k[i] /= s;
    const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let j = -r; j <= r; j++) {
          const xx = x + j < 0 ? -(x + j) - 1 : x + j >= w ? 2 * w - (x + j) - 1 : x + j;
          acc += data[row + Math.min(w - 1, Math.max(0, xx))] * k[j + r];
        }
        tmp[row + x] = acc;
      }
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let j = -r; j <= r; j++) {
          const yy = y + j < 0 ? -(y + j) - 1 : y + j >= h ? 2 * h - (y + j) - 1 : y + j;
          acc += tmp[Math.min(h - 1, Math.max(0, yy)) * w + x] * k[j + r];
        }
        out[y * w + x] = acc;
      }
    }
    return out;
  }
  function bin(data, w, h, b) {
    const bw = Math.floor(w / b), bh = Math.floor(h / b), out = new Float32Array(bw * bh);
    for (let y = 0; y < bh; y++)
      for (let x = 0; x < bw; x++) {
        let s = 0;
        for (let j = 0; j < b; j++) { const row = (y * b + j) * w + x * b; for (let i = 0; i < b; i++) s += data[row + i]; }
        out[y * bw + x] = s / (b * b);
      }
    return { data: out, w: bw, h: bh };
  }
  function components(mask, w, h, onlyLargest) {
    const lab = new Int32Array(w * h), stack = new Int32Array(w * h);
    let n = 0, best = 0, bestSize = 0;
    const comps = [];
    for (let i = 0; i < w * h; i++) {
      if (!mask[i] || lab[i]) continue;
      n++;
      let sp = 0, size = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
      stack[sp++] = i; lab[i] = n;
      while (sp) {
        const p = stack[--sp]; size++;
        const x = p % w, y = (p - x) / w;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && mask[p - 1] && !lab[p - 1]) { lab[p - 1] = n; stack[sp++] = p - 1; }
        if (x < w - 1 && mask[p + 1] && !lab[p + 1]) { lab[p + 1] = n; stack[sp++] = p + 1; }
        if (y > 0 && mask[p - w] && !lab[p - w]) { lab[p - w] = n; stack[sp++] = p - w; }
        if (y < h - 1 && mask[p + w] && !lab[p + w]) { lab[p + w] = n; stack[sp++] = p + w; }
      }
      if (!onlyLargest) comps.push({ id: n, size, x0, x1, y0, y1 });
      if (size > bestSize) { bestSize = size; best = n; }
    }
    return { lab, n, best, bestSize, comps };
  }
  function largest(mask, w, h) {
    const { lab, best } = components(mask, w, h, true);
    const out = new Uint8Array(w * h);
    if (best) for (let i = 0; i < out.length; i++) out[i] = lab[i] === best ? 1 : 0;
    return out;
  }
  function count(mask) { let c = 0; for (let i = 0; i < mask.length; i++) c += mask[i]; return c; }
  function fillHoles(mask, w, h) {
    const reach = new Uint8Array(w * h), stack = new Int32Array(w * h);
    let sp = 0;
    const push = (p) => { if (!mask[p] && !reach[p]) { reach[p] = 1; stack[sp++] = p; } };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (sp) {
      const p = stack[--sp], x = p % w, y = (p - x) / w;
      if (x > 0) push(p - 1); if (x < w - 1) push(p + 1); if (y > 0) push(p - w); if (y < h - 1) push(p + w);
    }
    const out = new Uint8Array(w * h);
    for (let i = 0; i < out.length; i++) out[i] = reach[i] ? 0 : 1;
    return out;
  }
  function erode(mask, w, h, it = 1) {
    let m = mask;
    for (let t = 0; t < it; t++) {
      const o = new Uint8Array(w * h);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const p = y * w + x;
          o[p] = m[p] && x > 0 && x < w - 1 && y > 0 && y < h - 1 && m[p - 1] && m[p + 1] && m[p - w] && m[p + w] ? 1 : 0;
        }
      m = o;
    }
    return m;
  }
  function dilate(mask, w, h, it = 1) {
    let m = mask;
    for (let t = 0; t < it; t++) {
      const o = new Uint8Array(w * h);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const p = y * w + x;
          o[p] = m[p] || (x > 0 && m[p - 1]) || (x < w - 1 && m[p + 1]) || (y > 0 && m[p - w]) || (y < h - 1 && m[p + w]) ? 1 : 0;
        }
      m = o;
    }
    return m;
  }
  const closing = (m, w, h, it) => erode(dilate(m, w, h, it), w, h, it);
  const opening = (m, w, h, it) => dilate(erode(m, w, h, it), w, h, it);

  // ------------------------------------------------------------------ circles
  function fitCircle(xs, ys) {
    const n = xs.length;
    if (n < 5) return null;
    let sxx = 0, sxy = 0, syy = 0, sx = 0, sy = 0, sxb = 0, syb = 0, sb = 0;
    for (let i = 0; i < n; i++) {
      const x = xs[i], y = ys[i], b = x * x + y * y;
      sxx += x * x; sxy += x * y; syy += y * y; sx += x; sy += y; sxb += x * b; syb += y * b; sb += b;
    }
    const A = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], B = [sxb, syb, sb];
    const sol = solve3(A, B);
    if (!sol) return null;
    const cx = sol[0] / 2, cy = sol[1] / 2;
    return { cx, cy, r: Math.sqrt(Math.max(sol[2] + cx * cx + cy * cy, 0)) };
  }
  function solve3(A, B) {
    const M = A.map((r, i) => [...r, B[i]]);
    for (let c = 0; c < 3; c++) {
      let p = c;
      for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      if (Math.abs(M[p][c]) < 1e-12) return null;
      [M[c], M[p]] = [M[p], M[c]];
      for (let r = 0; r < 3; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k < 4; k++) M[r][k] -= f * M[c][k]; }
    }
    return [M[0][3] / M[0][0], M[1][3] / M[1][1], M[2][3] / M[2][2]];
  }
  function maskCircle(mask, w, h) {
    const er = erode(mask, w, h, 1), xs = [], ys = [];
    let sx = 0, sy = 0, n = 0;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        if (mask[p]) { sx += x; sy += y; n++; if (!er[p]) { xs.push(x); ys.push(y); } }
      }
    const c = fitCircle(xs, ys);
    if (c) return c;
    return { cx: sx / Math.max(n, 1), cy: sy / Math.max(n, 1), r: Math.sqrt(n / Math.PI) };
  }

  /* Edge shape of the defocused disc: radius r(θ) of the boundary around the fitted
     centre, expanded in harmonics. m=2 → oval (astigmatism, or seeing/off-axis),
     m=3 → triangular (pinched optics: mirror clips too tight). Returned as complex
     coefficients relative to the mean radius, so frames can be vector-averaged:
     real aberrations keep their orientation, seeing wobble averages away. */
  function edgeHarmonics(mask, w, h, c) {
    const er = erode(mask, w, h, 1), bins = 72, sum = new Float64Array(bins), cnt = new Float64Array(bins);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        if (!mask[p] || er[p]) continue;
        const dx = x - c.cx, dy = y - c.cy, k = Math.floor(((Math.atan2(dy, dx) + Math.PI) / (2 * Math.PI)) * bins) % bins;
        sum[k] += Math.hypot(dx, dy); cnt[k]++;
      }
    const rs = [], th = [];
    for (let k = 0; k < bins; k++) if (cnt[k]) { rs.push(sum[k] / cnt[k]); th.push(((k + 0.5) / bins) * 2 * Math.PI - Math.PI); }
    if (rs.length < bins * 0.7) return null;
    const r0 = rs.reduce((a, b) => a + b, 0) / rs.length, out = {};
    for (const m of [2, 3]) {
      let a = 0, b = 0;
      for (let i = 0; i < rs.length; i++) { a += rs[i] * Math.cos(m * th[i]); b += rs[i] * Math.sin(m * th[i]); }
      out["m" + m] = [(2 * a) / rs.length / r0, (2 * b) / rs.length / r0];
    }
    return out;
  }
  function shapeVerdict(m2, m3) {
    // m2, m3: averaged complex coefficients; amplitudes are fractions of the radius
    const a2 = Math.hypot(...m2), a3 = Math.hypot(...m3), msgs = [];
    if (a3 > 0.025) msgs.push({ level: a3 > 0.05 ? 0 : 1, text: `Donut looks triangular (${(a3 * 100).toFixed(1)} %): classic sign of pinched optics. The primary's mirror clips are probably too tight; back them off until they just touch the mirror. Bolt adjustments can't fix this.` });
    if (a2 > 0.035) msgs.push({ level: a2 > 0.07 ? 0 : 1, text: `Donut looks oval (${(a2 * 100).toFixed(1)} %): astigmatism or a strained mirror, or the star isn't centred. If it persists with the star centred and a steady sky, check the mirror clips and that the primary isn't pinched in its cell.` });
    return { a2, a3, msgs };
  }

  // ------------------------------------------------------------------ donut
  function analyseDonut(img, opt = {}) {
    const level = opt.level ?? 0.25, minR = opt.minRadius ?? 8, sat = opt.saturation ?? 65535;
    const { w, h, data } = img;
    const st = sampleStats(data);
    const b = Math.max(1, Math.floor(Math.max(w, h) / 900));
    const bd = b > 1 ? bin(data, w, h, b) : { data, w, h };
    const bsm = blur(bd.data, bd.w, bd.h, 1.5);
    const bmask = new Uint8Array(bd.w * bd.h);
    const thr = st.bg + 6 * st.sigma / b;
    for (let i = 0; i < bmask.length; i++) bmask[i] = bsm[i] > thr ? 1 : 0;
    const C = components(bmask, bd.w, bd.h, false);
    const base = { ok: false, thumb: bd, bin: b, bg: st.bg };
    if (!C.best || C.bestSize * b * b < Math.PI * minR * minR * 0.3)
      return { ...base, message: "No defocused star found - check exposure / pointing." };
    const cc = C.comps.find((c) => c.id === C.best);
    const ext = Math.max(cc.x1 - cc.x0, cc.y1 - cc.y0) * b;
    const pad = Math.floor(0.3 * ext) + 10;
    const x0 = Math.max(cc.x0 * b - pad, 0), x1 = Math.min((cc.x1 + 1) * b + pad, w);
    const y0 = Math.max(cc.y0 * b - pad, 0), y1 = Math.min((cc.y1 + 1) * b + pad, h);
    const cw = x1 - x0, ch = y1 - y0;
    const raw = new Float32Array(cw * ch);
    let peak = -Infinity;
    for (let y = 0; y < ch; y++)
      for (let x = 0; x < cw; x++) {
        const v = data[(y + y0) * w + x + x0];
        raw[y * cw + x] = v - st.bg;
        if (v > peak) peak = v;
      }
    const sm = blur(raw, cw, ch, 1.5);
    const det0 = new Uint8Array(cw * ch);
    for (let i = 0; i < det0.length; i++) det0[i] = sm[i] > 6 * st.sigma ? 1 : 0;
    const det = largest(det0, cw, ch);
    const vals = [];
    for (let i = 0; i < det.length; i++) if (det[i]) vals.push(sm[i]);
    const ringLevel = percentileOf(vals, 90);
    const rm = new Uint8Array(cw * ch);
    for (let i = 0; i < rm.length; i++) rm[i] = sm[i] > level * ringLevel ? 1 : 0;
    const ring = largest(rm, cw, ch);
    const disc = fillHoles(ring, cw, ch);
    const sh0 = new Uint8Array(cw * ch);
    for (let i = 0; i < sh0.length; i++) sh0[i] = disc[i] && !ring[i] ? 1 : 0;
    const shadow = largest(sh0, cw, ch);
    const crop = { x0, y0, w: cw, h: ch, data: raw };
    const o = maskCircle(disc, cw, ch);
    const base2 = { ...base, crop, outer: { cx: o.cx + x0, cy: o.cy + y0, r: o.r } };
    if (o.r < minR) return { ...base2, message: "Star too small - defocus further." };
    if (count(shadow) < Math.PI * (0.1 * o.r) ** 2)
      return { ...base2, message: "No central shadow - defocus further (aim for a donut ~60-100 px across)." };
    const ci = Math.round(o.cy) * cw + Math.round(o.cx);
    if (!disc[ci]) return { ...base2, message: "Shadow breaks through the disc - collimation is far out; use the Cheshire/laser first." };
    const s = maskCircle(shadow, cw, ch);
    const shape = edgeHarmonics(disc, cw, ch, o);
    let sw = 0, swx = 0, swy = 0;
    for (let y = 0; y < ch; y++)
      for (let x = 0; x < cw; x++) {
        const p = y * cw + x;
        if (ring[p] && sm[p] > 0) { sw += sm[p]; swx += sm[p] * (x - o.cx); swy += sm[p] * (y - o.cy); }
      }
    const dx = s.cx - o.cx, dy = s.cy - o.cy;
    const saturated = peak >= 0.98 * sat;
    return {
      ...base2,
      ok: true,
      message: saturated ? "Star saturated - shorten exposure" : "OK",
      inner: { cx: s.cx + x0, cy: s.cy + y0, r: s.r },
      dx, dy,
      nx: dx / o.r, ny: dy / o.r,
      offsetFrac: Math.hypot(dx, dy) / o.r,
      ringDx: sw ? swx / sw : NaN, ringDy: sw ? swy / sw : NaN,
      peak, saturated, shape,
      fieldPos: [(o.cx + x0) / w, (o.cy + y0) / h],
    };
  }
  function verdict(f) {
    if (!isFinite(f)) return { text: "-", level: 0 };
    if (f < 0.02) return { text: "Excellent - leave it alone", level: 3 };
    if (f < 0.05) return { text: "Good - tweak only if corners show coma", level: 2 };
    if (f < 0.1) return { text: "Needs a small tweak", level: 1 };
    return { text: "Needs adjustment", level: 0 };
  }

  // ------------------------------------------------------------------ calibration
  function prescribe(J, off, opt = {}) {
    // J: [[jx0,jx1,jx2],[jy0,jy1,jy2]] normalised offset per +1 turn (clockwise)
    const gain = opt.gain ?? 0.7, step = opt.step ?? 1 / 16, maxTurn = opt.maxTurn ?? 0.5;
    const names = opt.names ?? ["A", "B", "C"];
    const t = [-gain * off[0], -gain * off[1]];
    const nb = J[0].length;
    const q = (v) => Math.max(-maxTurn, Math.min(maxTurn, Math.round(v / step) * step));
    let single = null;
    for (let i = 0; i < nb; i++) {
      const c0 = J[0][i], c1 = J[1][i], cc = c0 * c0 + c1 * c1;
      const tt = cc > 1e-12 ? (c0 * t[0] + c1 * t[1]) / cc : 0;
      const res = Math.hypot(t[0] - c0 * tt, t[1] - c1 * tt);
      if (!single || res < single.res) single = { res, bolt: i, turns: q(tt) };
    }
    // minimum-norm: x = J^T (J J^T)^-1 t
    let a = 0, bb = 0, d = 0;
    for (let i = 0; i < nb; i++) { a += J[0][i] ** 2; bb += J[0][i] * J[1][i]; d += J[1][i] ** 2; }
    const det = a * d - bb * bb;
    let combo = [];
    if (Math.abs(det) > 1e-12) {
      const u = (d * t[0] - bb * t[1]) / det, v = (-bb * t[0] + a * t[1]) / det;
      combo = J[0].map((_, i) => ({ bolt: i, turns: q(J[0][i] * u + J[1][i] * v) }));
    }
    return { single: { ...single, name: names[single.bolt] }, combo: combo.map((c) => ({ ...c, name: names[c.bolt] })) };
  }
  function fmtTurn(t) {
    if (!t) return "no change";
    const a = Math.abs(t);
    let txt = a.toFixed(2);
    for (const d of [1, 2, 4, 8, 16]) {
      const n = a * d;
      if (Math.abs(n - Math.round(n)) < 1e-6) {
        const whole = Math.floor(Math.round(n) / d), rem = Math.round(n) % d;
        txt = ((whole ? whole + " " : "") + (rem ? rem + "/" + d : "")).trim();
        break;
      }
    }
    return `${txt} turn ${t > 0 ? "clockwise" : "anticlockwise"}`;
  }

  // ------------------------------------------------------------------ field map
  function adaptiveMoments(cut, size, x0, y0) {
    let cx = x0, cy = y0, a = 4, b = 0, c = 4; // weight covariance [[a,b],[b,c]]
    let M = null;
    for (let it = 0; it < 40; it++) {
      const det = a * c - b * b;
      if (det <= 1e-6) return null;
      const ia = c / det, ib = -b / det, ic = a / det;
      let s = 0, sx = 0, sy = 0;
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          const dx = x - cx, dy = y - cy;
          const wgt = Math.exp(-0.5 * (ia * dx * dx + 2 * ib * dx * dy + ic * dy * dy)) * cut[y * size + x];
          s += wgt; sx += wgt * x; sy += wgt * y;
        }
      if (s <= 0) return null;
      const ncx = sx / s, ncy = sy / s;
      let mxx = 0, mxy = 0, myy = 0;
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          const dx = x - cx, dy = y - cy;
          const wgt = Math.exp(-0.5 * (ia * dx * dx + 2 * ib * dx * dy + ic * dy * dy)) * cut[y * size + x];
          const ex = x - ncx, ey = y - ncy;
          mxx += wgt * ex * ex; mxy += wgt * ex * ey; myy += wgt * ey * ey;
        }
      mxx /= s; mxy /= s; myy /= s;
      if (mxx <= 0 || myy <= 0 || mxx * myy - mxy * mxy <= 0) return null;
      const na = 2 * mxx, nb = 2 * mxy, nc = 2 * myy;
      const conv = Math.abs(na - a) + Math.abs(nc - c) + Math.abs(nb - b) + Math.abs(ncx - cx) + Math.abs(ncy - cy);
      a = na; b = nb; c = nc; cx = ncx; cy = ncy;
      M = [a, b, c];
      if (a > size * size || c > size * size) return null;
      if (conv < 1e-4) break;
    }
    if (!M) return null;
    const [xx, xy, yy] = M, tr = xx + yy, dt = xx * yy - xy * xy;
    const disc = Math.sqrt(Math.max(tr * tr / 4 - dt, 0));
    const l1 = tr / 2 + disc, l2 = Math.max(tr / 2 - disc, 1e-6);
    return {
      x: cx, y: cy,
      fwhm: 2.3548 * Math.sqrt(Math.sqrt(l1 * l2)),
      ecc: Math.sqrt(Math.max(1 - l2 / l1, 0)),
      angle: 0.5 * Math.atan2(2 * xy, xx - yy),
      e1: (xx - yy) / tr, e2: (2 * xy) / tr,
    };
  }

  function measureStars(img, opt = {}) {
    const { w, h, data } = img;
    const nsig = opt.nsigma ?? 8, box = opt.box ?? 12, maxStars = opt.maxStars ?? 500, sat = opt.saturation ?? 65535;
    const st = sampleStats(data);
    const sm = blur(data, w, h, 1.0);
    const mask = new Uint8Array(w * h);
    const thr = st.bg + nsig * st.sigma;
    for (let i = 0; i < mask.length; i++) mask[i] = sm[i] > thr ? 1 : 0;
    const C = components(mask, w, h, false);
    const cands = [];
    for (const cp of C.comps) {
      const cw = cp.x1 - cp.x0 + 1, chh = cp.y1 - cp.y0 + 1;
      if (cp.size < 3 || cw > 4 * box || chh > 4 * box) continue;
      let pk = -Infinity, px = 0, py = 0;
      for (let y = cp.y0; y <= cp.y1; y++)
        for (let x = cp.x0; x <= cp.x1; x++) {
          const p = y * w + x;
          if (C.lab[p] === cp.id && data[p] > pk) { pk = data[p]; px = x; py = y; }
        }
      if (pk >= 0.95 * sat) continue;
      cands.push({ pk, px, py });
    }
    cands.sort((p, q) => q.pk - p.pk);
    const size = 2 * box + 1, stars = [];
    const cut = new Float32Array(size * size);
    for (const cd of cands) {
      if (stars.length >= maxStars) break;
      const x0 = cd.px - box, y0 = cd.py - box;
      if (x0 < 0 || y0 < 0 || x0 + size > w || y0 + size > h) continue;
      const ann = [];
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          const v = data[(y0 + y) * w + x0 + x];
          cut[y * size + x] = v;
          if (Math.hypot(x - box, y - box) > box - 2) ann.push(v);
        }
      const lb = percentileOf(ann, 50);
      for (let i = 0; i < cut.length; i++) cut[i] -= lb;
      const m = adaptiveMoments(cut, size, box, box);
      if (!m || !(m.fwhm > 1 && m.fwhm < box)) continue;
      stars.push({ x: m.x + x0, y: m.y + y0, fwhm: m.fwhm, ecc: m.ecc, angle: m.angle, e1: m.e1, e2: m.e2, peak: cd.pk - st.bg });
    }
    return stars;
  }

  const median = (a) => percentileOf(a, 50);

  // weighted linear least squares: rows of A (n x p), b (n), w (n). Returns {x, cov, rms}
  function lstsq(A, b, w) {
    const n = A.length, p = A[0].length;
    const N = Array.from({ length: p }, () => new Float64Array(p)), y = new Float64Array(p);
    for (let i = 0; i < n; i++) {
      const wi = w ? w[i] : 1, r = A[i];
      for (let j = 0; j < p; j++) { y[j] += wi * r[j] * b[i]; for (let k = 0; k < p; k++) N[j][k] += wi * r[j] * r[k]; }
    }
    const inv = invert(N);
    if (!inv) return null;
    const x = inv.map((row) => row.reduce((s, v, k) => s + v * y[k], 0));
    let ss = 0, sw = 0;
    for (let i = 0; i < n; i++) { const wi = w ? w[i] : 1; const r = A[i].reduce((s, v, k) => s + v * x[k], 0) - b[i]; ss += wi * r * r; sw += wi; }
    const s2 = ss / Math.max(1, n - p) * (n / Math.max(sw, 1e-12));
    return { x, cov: inv.map((row) => row.map((v) => v * s2)), rms: Math.sqrt(ss / Math.max(sw, 1e-12)) };
  }
  function invert(M) {
    const p = M.length, A = M.map((r, i) => [...r, ...Array.from({ length: p }, (_, k) => (k === i ? 1 : 0))]);
    for (let c = 0; c < p; c++) {
      let piv = c;
      for (let r = c + 1; r < p; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
      if (Math.abs(A[piv][c]) < 1e-14) return null;
      [A[c], A[piv]] = [A[piv], A[c]];
      const d = A[c][c];
      for (let k = 0; k < 2 * p; k++) A[c][k] /= d;
      for (let r = 0; r < p; r++) if (r !== c) { const f = A[r][c]; if (f) for (let k = 0; k < 2 * p; k++) A[r][k] -= f * A[c][k]; }
    }
    return A.map((r) => r.slice(p));
  }

  /* Coma / aberration centre from a focused field.
     Star ellipticity (spin-2: e1, e2) from miscollimation coma grows away from the
     "coma-free point" P:  e = k * ((u-px)^2-(v-py)^2, 2(u-px)(v-py)) + constant.
     The constant absorbs uniform elongation (guiding, astigmatism). The fit is linear
     in (k, k*px, k*py, c1, c2). u, v are normalised by the half-diagonal. */
  function fitComa(stars, w, h) {
    const R = Math.hypot(w, h) / 2;
    let use = stars.filter((s) => isFinite(s.e1) && isFinite(s.e2));
    let fit = null;
    for (let pass = 0; pass < 3 && use.length >= 20; pass++) {
      const A = [], b = [], wt = [];
      for (const s of use) {
        const u = (s.x - w / 2) / R, v = (s.y - h / 2) / R;
        A.push([u * u - v * v, -2 * u, 2 * v, 1, 0]); b.push(s.e1); wt.push(1);
        A.push([2 * u * v, -2 * v, -2 * u, 0, 1]); b.push(s.e2); wt.push(1);
      }
      fit = lstsq(A, b, wt);
      if (!fit) return null;
      const lim = 3 * fit.rms;
      const keep = use.filter((s, i) => {
        const r1 = A[2 * i].reduce((t, v, k) => t + v * fit.x[k], 0) - s.e1, r2 = A[2 * i + 1].reduce((t, v, k) => t + v * fit.x[k], 0) - s.e2;
        return Math.hypot(r1, r2) < lim * 1.5;
      });
      if (keep.length === use.length) break;
      use = keep;
    }
    if (!fit) return null;
    const [k, kp, kq, c1, c2] = fit.x, sk = Math.sqrt(Math.max(fit.cov[0][0], 0));
    const signif = Math.abs(k) / Math.max(sk, 1e-12);
    const px = kp / k, py = kq / k;
    // propagate errors for px, py (first order)
    const ep = Math.sqrt(Math.max(fit.cov[1][1] / (k * k) + (kp * kp * fit.cov[0][0]) / k ** 4 - (2 * kp * fit.cov[0][1]) / k ** 3, 0));
    const eq = Math.sqrt(Math.max(fit.cov[2][2] / (k * k) + (kq * kq * fit.cov[0][0]) / k ** 4 - (2 * kq * fit.cov[0][2]) / k ** 3, 0));
    return {
      k, signif, px, py, ep, eq, c1, c2, n: use.length, R,
      cxPix: w / 2 + px * R, cyPix: h / 2 + py * R,
      offsetFrac: Math.hypot(px, py),
      usable: signif > 4 && Math.hypot(px, py) < 1.5,
    };
  }

  /* Sensor tilt: plane fit of FWHM across the frame. Returns the FWHM change across
     half the frame (as a fraction of the centre FWHM) along x and y. */
  function fitTilt(stars, w, h) {
    let use = stars.slice(), fit = null;
    for (let pass = 0; pass < 3 && use.length >= 15; pass++) {
      const A = use.map((s) => [1, (s.x - w / 2) / (w / 2), (s.y - h / 2) / (h / 2)]);
      fit = lstsq(A, use.map((s) => s.fwhm));
      if (!fit) return null;
      const lim = 3 * fit.rms;
      const keep = use.filter((s, i) => Math.abs(A[i].reduce((t, v, k) => t + v * fit.x[k], 0) - s.fwhm) < lim);
      if (keep.length === use.length) break;
      use = keep;
    }
    if (!fit) return null;
    const [a, bx, by] = fit.x;
    return { centre: a, tx: bx / a, ty: by / a, mag: Math.hypot(bx, by) / a, ex: Math.sqrt(fit.cov[1][1]) / a, ey: Math.sqrt(fit.cov[2][2]) / a, n: use.length };
  }
  function analyseField(stars, w, h) {
    const rep = { n: stars.length, gridFwhm: [], gridEcc: [], diagnosis: [] };
    if (stars.length < 15) {
      rep.diagnosis.push("Too few stars measured - expose longer or pick a richer field.");
      return rep;
    }
    for (let j = 0; j < 3; j++) {
      rep.gridFwhm.push([]); rep.gridEcc.push([]);
      for (let i = 0; i < 3; i++) {
        const sel = stars.filter((s) => Math.min(2, Math.floor((s.x / w) * 3)) === i && Math.min(2, Math.floor((s.y / h) * 3)) === j);
        rep.gridFwhm[j].push(sel.length >= 3 ? median(sel.map((s) => s.fwhm)) : NaN);
        rep.gridEcc[j].push(sel.length >= 3 ? median(sel.map((s) => s.ecc)) : NaN);
      }
    }
    const G = rep.gridFwhm, E = rep.gridEcc;
    rep.centre = G[1][1];
    rep.corners = { "top-left": G[0][0], "top-right": G[0][2], "bottom-left": G[2][0], "bottom-right": G[2][2] };
    const cv = Object.values(rep.corners).filter(isFinite);
    rep.tiltPct = cv.length >= 2 && isFinite(rep.centre) ? ((Math.max(...cv) - Math.min(...cv)) / rep.centre) * 100 : NaN;
    let num = 0, den = 0, k = 0;
    for (const s of stars) {
      const dx = s.x - w / 2, dy = s.y - h / 2;
      if (Math.hypot(dx / (w / 2), dy / (h / 2)) > 0.6 && s.ecc > 0.3) {
        num += s.ecc * Math.cos(2 * (s.angle - Math.atan2(dy, dx))); den += s.ecc; k++;
      }
    }
    rep.radial = k >= 5 ? num / den : NaN;
    let re = 0, im = 0, we = 0;
    for (const s of stars) { re += s.ecc * Math.cos(2 * s.angle); im += s.ecc * Math.sin(2 * s.angle); we += s.ecc; }
    const coh = we ? Math.hypot(re, im) / we : 0;
    const medE = median(stars.map((s) => s.ecc));
    const worst = Object.entries(rep.corners).filter(([, v]) => isFinite(v)).sort((p, q) => q[1] - p[1])[0];
    if (rep.tiltPct > 15) rep.diagnosis.push(`Tilt likely: corner FWHM differs by ${rep.tiltPct.toFixed(0)}% of centre (worst: ${worst[0]}).`);
    if (rep.radial > 0.4) rep.diagnosis.push("Outer stars elongated radially - coma corrector probably too close to the sensor (add spacing), or collimation off.");
    else if (rep.radial < -0.4) rep.diagnosis.push("Outer stars elongated tangentially - corrector probably too far from the sensor (reduce spacing).");
    if (coh > 0.5 && medE > 0.4) rep.diagnosis.push("Stars elongated the same way across the frame - check guiding/tracking before blaming the optics.");
    if (E[1][1] > 0.45) rep.diagnosis.push("Centre stars elongated - collimation (or guiding) is the first suspect.");
    rep.coma = fitComa(stars, w, h);
    rep.tiltPlane = fitTilt(stars, w, h);
    if (rep.coma && rep.coma.usable && rep.coma.offsetFrac > 0.15)
      rep.diagnosis.push(`Coma pattern is centred ${(rep.coma.offsetFrac * 100).toFixed(0)}% of the half-diagonal away from the frame centre - fine-tune collimation with the focused-field mode.`);
    if (!rep.diagnosis.length) rep.diagnosis.push("No significant tilt, spacing or collimation signature - looks healthy.");
    return rep;
  }

  // ------------------------------------------------------------------ secondary (daytime photo)
  function analyseSecondary(img) {
    const { w, h, data } = img;
    const scale = Math.max(w, h) / 400;
    const sm = blur(data, w, h, Math.max(1, 1.5 * scale));
    const all = [];
    const stp = Math.max(1, Math.floor(sm.length / 100000));
    for (let i = 0; i < sm.length; i += stp) all.push(sm[i]);
    const t0 = otsu(all), lo = percentileOf(all, 5);
    const m0 = new Uint8Array(w * h);
    for (let i = 0; i < m0.length; i++) m0[i] = sm[i] > lo + 0.5 * (t0 - lo) ? 1 : 0;
    const outerMask = fillHoles(largest(m0, w, h), w, h);
    if (count(outerMask) < 100) return { ok: false, message: "Couldn't find the lit secondary - light the tube evenly (white sheet or flat panel)." };
    const ov = [];
    for (let i = 0; i < outerMask.length; i++) if (outerMask[i]) ov.push(sm[i]);
    const loT = otsu(ov), hiT = percentileOf(ov, 99);
    const it = Math.max(2, Math.floor(3 * scale));
    // Collect every threshold that gives a closed ring around a dark hole, then use
    // the middle of that plateau - the first/last valid levels are noise-sensitive.
    const outerArea = count(outerMask), valid = [];
    for (let s = 0; s < 25; s++) {
      const t = hiT + (loT - hiT) * (s / 24);
      const m = new Uint8Array(w * h);
      for (let i = 0; i < m.length; i++) m[i] = outerMask[i] && sm[i] > t ? 1 : 0;
      const closed = largest(closing(m, w, h, it), w, h); // bridge spider-vane gaps first
      if (count(closed) < 50) continue;
      const filled = fillHoles(closed, w, h);
      const hm = new Uint8Array(w * h);
      for (let i = 0; i < hm.length; i++) hm[i] = filled[i] && !closed[i] ? 1 : 0;
      const hole = largest(hm, w, h), fa = count(filled), ha = count(hole);
      if (ha > 0.03 * fa && fa < 0.85 * outerArea && ha < 0.7 * fa)
        valid.push({ filled, hole, c: maskCircle(filled, w, h), d: maskCircle(hole, w, h) });
      else if (valid.length >= 2) break;
    }
    // Brightest threshold whose ring agrees with the next one down: high enough to stay
    // inside the mirror rim, but past the noisy levels where the ring is ragged.
    const same = (a, b) => Math.hypot(a.c.cx - b.c.cx, a.c.cy - b.c.cy) < 0.02 * a.c.r && Math.abs(a.c.r - b.c.r) < 0.03 * a.c.r &&
      Math.hypot(a.d.cx - b.d.cx, a.d.cy - b.d.cy) < 0.03 * a.d.r;
    let pick = valid[0] || null;
    for (let i = 0; i + 1 < valid.length; i++) if (same(valid[i], valid[i + 1])) { pick = valid[i + 1]; break; }
    const primary = pick && pick.filled, shadow = pick && fillHoles(pick.hole, w, h);
    const outer = maskCircle(outerMask, w, h);
    if (!primary) return { ok: false, message: "Couldn't find a closed primary-mirror reflection around the secondary shadow.", outer };
    const p = maskCircle(primary, w, h), s = maskCircle(shadow, w, h);
    const pv = [p.cx - outer.cx, p.cy - outer.cy], sv = [s.cx - p.cx, s.cy - p.cy];
    return {
      ok: true, message: "OK", outer, primary: p, shadow: s,
      primaryVsOuterPct: (Math.hypot(...pv) / outer.r) * 100,
      shadowVsPrimaryPct: (Math.hypot(...sv) / p.r) * 100,
      pv, sv,
    };
  }

  // ------------------------------------------------------------------ synthetic data (demo + tests)
  function rng(seed) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
  function gauss(r) { let u = 0, v = 0; while (!u) u = r(); v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
  function synthDonut(o = {}) {
    const w = o.w ?? 640, h = o.h ?? 480, R = o.R ?? 40, rf = o.rFrac ?? 0.4;
    const cx = o.cx ?? w / 2, cy = o.cy ?? h / 2, off = o.offset ?? [0, 0];
    const r = rng(o.seed ?? 1);
    const pupil = new Float32Array(w * h);
    const sx = cx + off[0], sy = cy + off[1];
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const ang = Math.atan2(y - cy, x - cx), Re = R * (1 + (o.oval ?? 0) * Math.cos(2 * (ang - (o.ovalAngle ?? 0))) + (o.tri ?? 0) * Math.cos(3 * (ang - (o.triAngle ?? 0))));
        const inD = Math.hypot(x - cx, y - cy) <= Re, inS = Math.hypot(x - sx, y - sy) <= R * rf;
        const vane = Math.abs(x - sx) < 1 || Math.abs(y - sy) < 1;
        pupil[y * w + x] = inD && !inS && !vane ? 1 : 0;
      }
    const b = blur(pupil, w, h, o.seeing ?? 1.5);
    const amp = o.amp ?? 4000, bg = o.bg ?? 800, noise = o.noise ?? 15;
    for (let i = 0; i < b.length; i++) b[i] = b[i] * amp + bg + noise * gauss(r);
    return { w, h, data: b };
  }
  function synthField(o = {}) {
    const w = o.w ?? 1280, h = o.h ?? 720, n = o.n ?? 300, fwhm = o.fwhm ?? 2.6, tilt = o.tilt ?? 0, radial = o.radial ?? 0;
    const coma = o.coma ?? 0, cc = o.comaCentre ?? [0, 0], tiltY = o.tiltY ?? 0, RD = Math.hypot(w, h) / 2;
    const r = rng(o.seed ?? 2), data = new Float32Array(w * h), s0 = fwhm / 2.3548;
    for (let i = 0; i < data.length; i++) data[i] = 500 + 8 * gauss(r);
    for (let k = 0; k < n; k++) {
      const x = 15 + r() * (w - 30), y = 15 + r() * (h - 30), amp = 300 + r() * 7700;
      const rn = Math.hypot((x - w / 2) / (w / 2), (y - h / 2) / (h / 2));
      const s = s0 * (1 + (tilt * (x - w / 2)) / w + (tiltY * (y - h / 2)) / h), e = radial * rn * rn;
      const phi = Math.atan2(y - h / 2, x - w / 2) + (e >= 0 ? 0 : Math.PI / 2);
      const sa = s * (1 + Math.abs(e)), sb = s;
      // covariance = rotated (sa, sb) ellipse + coma term k*s^2*d d^T around the coma centre
      const cp = Math.cos(phi), sp = Math.sin(phi);
      let cxx = sa * sa * cp * cp + sb * sb * sp * sp, cyy = sa * sa * sp * sp + sb * sb * cp * cp, cxy = (sa * sa - sb * sb) * cp * sp;
      if (coma) {
        const du = (x - w / 2) / RD - cc[0], dv = (y - h / 2) / RD - cc[1];
        cxx += coma * s * s * du * du; cyy += coma * s * s * dv * dv; cxy += coma * s * s * du * dv;
      }
      const det = cxx * cyy - cxy * cxy, ia = cyy / det, ib = -cxy / det, ic = cxx / det;
      for (let yy = Math.floor(y) - 12; yy <= Math.floor(y) + 12; yy++)
        for (let xx = Math.floor(x) - 12; xx <= Math.floor(x) + 12; xx++) {
          const dx = xx - x, dy = yy - y;
          data[yy * w + xx] += amp * Math.exp(-0.5 * (ia * dx * dx + 2 * ib * dx * dy + ic * dy * dy));
        }
    }
    return { w, h, data };
  }

  function synthFocuser(o = {}) {
    const w = o.w ?? 480, h = o.h ?? 480, sec = o.sec ?? [0, 0], pri = o.pri ?? [0, 0];
    const r = rng(o.seed ?? 5), R0 = 150, R1 = 100, R2 = 42;
    const cx0 = w / 2, cy0 = h / 2, cx1 = cx0 + sec[0] * R0, cy1 = cy0 + sec[1] * R0;
    const cx2 = cx1 + pri[0] * R1, cy2 = cy1 + pri[1] * R1;
    const d = new Float32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let v = 6;
        const d0 = Math.hypot(x - cx0, y - cy0), d1 = Math.hypot(x - cx1, y - cy1), d2 = Math.hypot(x - cx2, y - cy2);
        if (d0 < R0) v = 110;
        if (d1 < R1 + 4) v = 40; // mirror cell rim
        if (d1 < R1) v = 225;
        if (d1 < R1 && (Math.abs(x - cx2) < 1.5 || Math.abs(y - cy2) < 1.5)) v = 60; // spider vanes
        if (d2 < R2) v = 12;
        d[y * w + x] = v + 3 * gauss(r);
      }
    return { w, h, data: blur(d, w, h, 1.2) };
  }

  // FITS header helpers (NINA keywords, with common alternatives)
  function headerInfo(hdr = {}) {
    const num = (...ks) => { for (const k of ks) { const v = hdr[k]; if (typeof v === "number" && isFinite(v)) return v; } return null; };
    return {
      alt: num("CENTALT", "OBJCTALT", "ALTITUDE", "TELALT"),
      temp: num("FOCTEMP", "FOCUSTEM", "AMBTEMP", "TEMPERAT"),
      rot: num("ROTATANG", "ROTATOR", "OBJCTROT", "POSANGLE"),
      pier: typeof hdr.PIERSIDE === "string" ? hdr.PIERSIDE : null,
      date: hdr["DATE-OBS"] || null,
      exp: num("EXPOSURE", "EXPTIME"),
    };
  }
  function rotateJ(J, deg) {
    if (!deg) return J;
    const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
    return [J[0].map((x, i) => c * x - s * J[1][i]), J[0].map((x, i) => s * x + c * J[1][i])];
  }
  function spokenTurn(t) {
    if (!t) return "no change";
    const a = Math.abs(t), words = { 1: "a", 2: "two", 3: "three", 4: "four", 5: "five", 6: "six", 7: "seven", 8: "eight" };
    const names = { 16: "sixteenth", 8: "eighth", 4: "quarter", 2: "half" };
    let txt = a.toFixed(2) + " of a";
    for (const d of [1, 2, 4, 8, 16]) {
      const n = Math.round(a * d);
      if (Math.abs(a * d - n) < 1e-6) {
        const whole = Math.floor(n / d), rem = n % d;
        txt = [whole ? `${whole === 1 ? "one" : whole} full` : "", rem ? `${rem === 1 ? (d === 2 ? "a" : "one") : words[rem] || rem} ${names[d]}${rem > 1 ? "s" : ""}` : ""].filter(Boolean).join(" and ");
        break;
      }
    }
    return `${txt} turn ${t > 0 ? "clockwise" : "anticlockwise"}`;
  }

  return {
    headerInfo, rotateJ, shapeVerdict, spokenTurn, fitComa, fitTilt, lstsq,
    synthFocuser,
    parseFITS, sampleStats, percentileOf, blur, bin, analyseDonut, verdict, prescribe, fmtTurn,
    measureStars, analyseField, analyseSecondary, synthDonut, synthField, gauss, rng,
  };
})();
if (typeof module !== "undefined") module.exports = Core;
