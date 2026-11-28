/* Collimation Assistant - UI */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const BOLTS = ["A", "B", "C"];
  const DEFAULTS = { average: 8, gain: 0.7, turn: 0.125, saturation: 65535, arrow: 8, scale: 1.16, depth: 3, poll: 1000,
    autoAvg: 1, voice: 1, beeps: 1, defocusSteps: 300, defocusDir: 1, targetDonutR: 40, refocusAF: 0, ninaHost: "localhost", ninaPort: 1888, donutExp: 2, fieldExp: 15, gainNina: "", camAngle: "", rotSign: 1, tiltScrews: 3 };

  const store = {
    get(k, d) { try { const v = localStorage.getItem("collim." + k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem("collim." + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
  };

  const S = {
    settings: { ...DEFAULTS, ...store.get("settings", {}) },
    cal: store.get("cal", null), // {J:[[..],[..]], turn, date}
    dir: null, seen: new Map(), pollTimer: null, scanning: false,
    demo: null,
    hist: [], series: [], frames: 0,
    last: null, // {img, res, name}
    collector: null,
    wiz: null,
  };
  window.App = S; // handy for debugging

  // ------------------------------------------------------------------ helpers
  function toast(msg, ms = 3500) {
    const t = $("toast"); t.textContent = msg; t.style.display = "block";
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.style.display = "none"), ms);
  }
  function setStatus(text, kind) {
    $("statusText").textContent = text;
    $("statusDot").className = "dot" + (kind ? " " + kind : "");
  }
  const pct = (v) => (isFinite(v) ? (v * 100).toFixed(1) : "–");
  const tick = () => new Promise((r) => setTimeout(r, 0));

  // tabs
  document.querySelectorAll("nav button").forEach((b) =>
    b.addEventListener("click", () => {
      document.querySelectorAll("nav button").forEach((x) => x.classList.toggle("active", x === b));
      document.querySelectorAll("main section").forEach((s) => s.classList.toggle("active", s.id === "tab-" + b.dataset.tab));
    }));

  // night mode
  if (store.get("night", false)) document.body.classList.add("night");
  $("btnNight").onclick = () => { document.body.classList.toggle("night"); store.set("night", document.body.classList.contains("night")); };

  // settings
  const setMap = { setAverage: "average", setGain: "gain", setTurn: "turn", setSat: "saturation", setArrow: "arrow", setScale: "scale", setDepth: "depth", setPoll: "poll",
    setAutoAvg: "autoAvg", setDefocusSteps: "defocusSteps", setDefocusDir: "defocusDir", setDonutR: "targetDonutR", setRefocusAF: "refocusAF", setVoice: "voice", setBeeps: "beeps", setNinaHost: "ninaHost", setNinaPort: "ninaPort", setDonutExp: "donutExp", setFieldExp: "fieldExp", setGainNina: "gainNina",
    setCamAngle: "camAngle", setRotSign: "rotSign", setTiltScrews: "tiltScrews" };
  const TEXT_SETTINGS = new Set(["ninaHost", "gainNina", "camAngle"]);
  $("btnSettings").onclick = () => { for (const [id, k] of Object.entries(setMap)) $(id).value = S.settings[k]; $("dlgSettings").showModal(); };
  $("btnSetCancel").onclick = () => $("dlgSettings").close();
  $("btnSetSave").onclick = () => {
    for (const [id, k] of Object.entries(setMap)) {
      if (TEXT_SETTINGS.has(k)) { S.settings[k] = $(id).value.trim(); continue; }
      const v = Number($(id).value);
      if (isFinite(v) && (v > 0 || ["rotSign", "voice", "beeps", "autoAvg", "defocusDir", "refocusAF"].includes(k))) S.settings[k] = v;
    }
    store.set("settings", S.settings); $("dlgSettings").close();
    if (S.dir) startPolling(); if (S.demo) startDemo(true);
    renderCollimate();
  };

  // ------------------------------------------------------------------ image drawing
  function stretchToCanvas(data, w, h, lo, hi) {
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const ctx = c.getContext("2d"), id = ctx.createImageData(w, h);
    const k = 255 / Math.max(hi - lo, 1e-6);
    for (let i = 0; i < w * h; i++) {
      const v = Math.max(0, Math.min(255, (data[i] - lo) * k));
      id.data[4 * i] = id.data[4 * i + 1] = id.data[4 * i + 2] = v; id.data[4 * i + 3] = 255;
    }
    ctx.putImageData(id, 0, 0); return c;
  }
  function percentileStretch(data, plo = 1, phi = 99.7) {
    const step = Math.max(1, Math.floor(data.length / 50000)), s = [];
    for (let i = 0; i < data.length; i += step) s.push(data[i]);
    return [Core.percentileOf(s, plo), Core.percentileOf(s, phi)];
  }
  function drawCircle(ctx, x, y, r, col, lw = 2) { ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI); ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.stroke(); }
  function drawArrow(ctx, x0, y0, x1, y1, col) {
    const a = Math.atan2(y1 - y0, x1 - x0), L = Math.hypot(x1 - x0, y1 - y0);
    ctx.strokeStyle = ctx.fillStyle = col; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
    if (L > 6) { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x1 - 16 * Math.cos(a - 0.4), y1 - 16 * Math.sin(a - 0.4)); ctx.lineTo(x1 - 16 * Math.cos(a + 0.4), y1 - 16 * Math.sin(a + 0.4)); ctx.closePath(); ctx.fill(); }
  }
  function canvasMessage(ctx, W, H, msg) {
    ctx.fillStyle = "rgba(0,0,0,.65)"; ctx.fillRect(0, H / 2 - 50, W, 100);
    ctx.fillStyle = "#ffb3b3"; ctx.font = "600 26px Segoe UI, sans-serif"; ctx.textAlign = "center";
    wrapText(ctx, msg, W / 2, H / 2 - 6, W - 60, 32);
  }
  function wrapText(ctx, text, x, y, maxW, lh) {
    const words = text.split(" "); let line = "", lines = [];
    for (const w of words) { const t = line ? line + " " + w : w; if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t; }
    lines.push(line);
    lines.forEach((l, i) => ctx.fillText(l, x, y + (i - (lines.length - 1) / 2) * lh));
  }

  function drawDonut(res, canvasId = "donutCanvas") {
    const cv = $(canvasId), ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
    if (!res) return;
    if (!res.crop) {
      const t = res.thumb, [lo, hi] = percentileStretch(t.data);
      const c = stretchToCanvas(t.data, t.w, t.h, lo, hi), s = Math.min(W / t.w, H / t.h);
      ctx.drawImage(c, (W - t.w * s) / 2, (H - t.h * s) / 2, t.w * s, t.h * s);
      canvasMessage(ctx, W, H, res.message);
      return;
    }
    const cr = res.crop, [lo, hi] = percentileStretch(cr.data, 1, 99.8);
    const c = stretchToCanvas(cr.data, cr.w, cr.h, lo, hi);
    const s = Math.min(W / cr.w, H / cr.h), ox = (W - cr.w * s) / 2, oy = (H - cr.h * s) / 2;
    ctx.imageSmoothingEnabled = s < 3; ctx.drawImage(c, ox, oy, cr.w * s, cr.h * s);
    const X = (x) => ox + (x - cr.x0 + 0.5) * s, Y = (y) => oy + (y - cr.y0 + 0.5) * s;
    if (res.outer) {
      drawCircle(ctx, X(res.outer.cx), Y(res.outer.cy), res.outer.r * s, "#3fd5e6", 2);
      ctx.strokeStyle = "#3fd5e6"; ctx.lineWidth = 1.5; const cx = X(res.outer.cx), cy = Y(res.outer.cy);
      ctx.beginPath(); ctx.moveTo(cx - 14, cy); ctx.lineTo(cx + 14, cy); ctx.moveTo(cx, cy - 14); ctx.lineTo(cx, cy + 14); ctx.stroke();
    }
    if (!res.ok) { canvasMessage(ctx, W, H, res.message); return; }
    drawCircle(ctx, X(res.inner.cx), Y(res.inner.cy), res.inner.r * s, "#ff9d3b", 2);
    const g = S.settings.arrow;
    drawArrow(ctx, X(res.outer.cx), Y(res.outer.cy), X(res.outer.cx + g * res.dx), Y(res.outer.cy + g * res.dy), "#ffe14a");
    ctx.fillStyle = "#8d95a8"; ctx.font = "16px Segoe UI, sans-serif"; ctx.textAlign = "left";
    ctx.fillText(`This frame: ${pct(res.offsetFrac)} %   ·   arrow ×${g}`, 12, H - 14);
  }

  // whole-frame map: where the star sits relative to the centre (for recentring)
  function drawStarPosition() {
    const cv = $("calPosCanvas"), ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
    const L = S.last, txt = $("calPosText");
    if (!L) { txt.textContent = "Waiting for frames…"; return; }
    const iw = L.img.w, ih = L.img.h, s = Math.min((W - 20) / iw, (H - 20) / ih);
    const ox = (W - iw * s) / 2, oy = (H - ih * s) / 2, cx = ox + (iw * s) / 2, cy = oy + (ih * s) / 2;
    ctx.strokeStyle = "#2a3044"; ctx.lineWidth = 2; ctx.strokeRect(ox, oy, iw * s, ih * s);
    // same tolerance the analysis uses: 10 % of the frame width/height
    ctx.strokeStyle = "#3ecf8e"; ctx.setLineDash([6, 5]); ctx.beginPath(); ctx.ellipse(cx, cy, 0.1 * iw * s, 0.1 * ih * s, 0, 0, 2 * Math.PI); ctx.stroke(); ctx.setLineDash([]);
    ctx.strokeStyle = "#3fd5e6"; ctx.beginPath(); ctx.moveTo(cx - 12, cy); ctx.lineTo(cx + 12, cy); ctx.moveTo(cx, cy - 12); ctx.lineTo(cx, cy + 12); ctx.stroke();
    const o = L.res.outer;
    if (!o) { txt.innerHTML = `<span class="warn">No star found</span>`; return; }
    const sx = ox + o.cx * s, sy = oy + o.cy * s, dx = o.cx - iw / 2, dy = o.cy - ih / 2;
    const off = Math.hypot(dx / iw, dy / ih) > 0.1;
    if (off) drawArrow(ctx, sx, sy, sx + (cx - sx) * 0.85, sy + (cy - sy) * 0.85, "#ffe14a");
    ctx.fillStyle = off ? "#ff9d3b" : "#3ecf8e"; ctx.beginPath(); ctx.arc(sx, sy, Math.max(6, o.r * s), 0, 2 * Math.PI); ctx.fill();
    const dist = Math.round(Math.hypot(dx, dy));
    const dir = `${dy < -20 ? "up" : dy > 20 ? "down" : ""}${Math.abs(dy) > 20 && Math.abs(dx) > 20 ? " and " : ""}${dx < -20 ? "left" : dx > 20 ? "right" : ""}`;
    txt.innerHTML = off ? `<span class="warn">Off-centre by ${dist} px</span><br><span class="muted">Star sits ${dir} of centre; move it along the yellow arrow.</span>`
                        : `<span class="l3">Centred</span> <span class="muted">(${dist} px from centre)</span>`;
  }
  document.querySelector('nav button[data-tab="calibrate"]').addEventListener("click", () => { if (S.last) { drawDonut(S.last.res, "calDonutCanvas"); drawStarPosition(); } });
  function renderShape(res) {
    const el = $("shapeNote"), sh = (S.shapes || []).slice(-Math.max(6, S.hist.length));
    const centred = res?.ok && Math.hypot(res.fieldPos[0] - 0.5, res.fieldPos[1] - 0.5) <= 0.1;
    if (!centred || sh.length < 6) { el.style.display = "none"; return; }
    const avg = (k) => [sh.reduce((a, s) => a + s[k][0], 0) / sh.length, sh.reduce((a, s) => a + s[k][1], 0) / sh.length];
    const v = Core.shapeVerdict(avg("m2"), avg("m3"));
    S.shapeLast = v;
    if (!v.msgs.length) { el.style.display = "none"; return; }
    el.style.display = ""; el.innerHTML = v.msgs.map((x) => `<div>${x.text}</div>`).join('<div style="height:8px"></div>');
  }
  function drawHistory() {
    const cv = $("histCanvas"), ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
    const d = S.series.slice(-150);
    const ymax = Math.max(8, ...d.map((p) => p.v * 100)) * 1.1;
    const Y = (v) => H - 10 - (v / ymax) * (H - 20);
    for (const [v, col] of [[2, "#3ecf8e"], [5, "#f0a43a"]]) { ctx.strokeStyle = col; ctx.setLineDash([6, 6]); ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, Y(v)); ctx.lineTo(W, Y(v)); ctx.stroke(); }
    ctx.setLineDash([]);
    ctx.fillStyle = "#8d95a8"; ctx.font = "14px Segoe UI"; ctx.fillText(ymax.toFixed(0) + " %", 6, 18);
    if (d.length < 2) return;
    ctx.strokeStyle = "#6aa8ff"; ctx.lineWidth = 2.5; ctx.beginPath();
    d.forEach((p, i) => { const x = (i / (d.length - 1)) * (W - 10) + 5; i ? ctx.lineTo(x, Y(p.v * 100)) : ctx.moveTo(x, Y(p.v * 100)); });
    ctx.stroke();
    ctx.fillStyle = "#ffe14a";
    d.forEach((p, i) => { if (p.mark) { const x = (i / (d.length - 1)) * (W - 10) + 5; ctx.fillRect(x - 1, 0, 2, H); } });
  }

  // ------------------------------------------------------------------ frame pipeline
  function analyse(img) { return Core.analyseDonut(img, { saturation: S.settings.saturation }); }

  function handleFrame(img, name) {
    frameArrived();
    if (S.fieldLive) return fieldFrame(img, name);
    const res = analyse(img);
    S.last = { img, res, name };
    S.frames++;
    if (res.ok) {
      if (!S.hist.length) { S.shapes = []; S.recent = S.recent || []; }
      S.hist.push([res.nx, res.ny]);
      S.recent = (S.recent || []).concat([[res.nx, res.ny]]).slice(-24);
      S.shapes = (S.shapes || []).concat(res.shape ? [res.shape] : []).slice(-24);
      const Nw = effN();
      while (S.hist.length > Nw) S.hist.shift();
      const m = mean(S.hist);
      S.series.push({ v: Math.hypot(m[0], m[1]) });
    }
    if (S.collector) feedCollector(res);
    onDonut(res, img);
    renderCollimate();
    return res;
  }
  S.handleFrame = handleFrame; // used by the self-tests
  /* Frames to average: the user's minimum, raised automatically when the seeing makes
     single readings jumpy, aiming for a ±0.5 % uncertainty on the averaged offset. */
  function effN() {
    const base = S.settings.average;
    if (!S.settings.autoAvg || !S.recent || S.recent.length < 6) return base;
    // scatter from the current averaging window when it's big enough (so a bolt turn
    // doesn't look like bad seeing), otherwise from the most recent frames
    const r = S.hist.length >= 6 ? S.hist : S.recent.slice(-12), m = mean(r), sd = std(r, m), sdMag = Math.hypot(sd[0], sd[1]);
    return Math.max(base, Math.min(24, Math.ceil((sdMag / 0.005) ** 2)));
  }
  const mean = (a) => [a.reduce((s, p) => s + p[0], 0) / a.length, a.reduce((s, p) => s + p[1], 0) / a.length];
  const std = (a, m) => [Math.sqrt(a.reduce((s, p) => s + (p[0] - m[0]) ** 2, 0) / a.length), Math.sqrt(a.reduce((s, p) => s + (p[1] - m[1]) ** 2, 0) / a.length)];

  function renderCollimate() {
    const L = S.last, res = L?.res;
    drawDonut(res); drawHistory();
    if ($("tab-calibrate").classList.contains("active")) { drawDonut(res, "calDonutCanvas"); drawStarPosition(); }
    const N = effN(), n = S.hist.length;
    const warns = [];
    if (res?.ok) {
      const [fx, fy] = res.fieldPos;
      if (Math.hypot(fx - 0.5, fy - 0.5) > 0.1) {
        const dx = (fx - 0.5) * L.img.w, dy = (fy - 0.5) * L.img.h;
        warns.push(`Star is off-centre by ${Math.round(Math.hypot(dx, dy))} px (${dy < -20 ? "top" : dy > 20 ? "bottom" : ""}${Math.abs(dy) > 20 && Math.abs(dx) > 20 ? "-" : ""}${dx < -20 ? "left" : dx > 20 ? "right" : ""} of centre) – recentre it; off-axis donuts look lopsided.`);
      }
      if (res.saturated) warns.push("Star is saturated – shorten the exposure.");
      if (res.outer.r > 160) warns.push("Donut is very large – defocus less for a sharper reading.");
    }
    $("warnings").textContent = warns.join(" ");
    $("frameInfo").textContent = L ? `${L.name} · frame ${S.frames} · averaging ${n}/${N}${N > S.settings.average ? " (raised for the seeing)" : ""}` : "";
    renderShape(res);
    if (!n) {
      $("bigNum").innerHTML = `–<small> %</small>`;
      $("verdict").textContent = res && !res.ok ? res.message : "Waiting for frames…";
      $("verdict").className = "verdict muted";
      return;
    }
    const m = mean(S.hist), f = Math.hypot(m[0], m[1]), v = Core.verdict(f);
    const sdv = n > 1 ? std(S.hist, m) : [NaN, NaN], unc = Math.hypot(sdv[0], sdv[1]) / Math.sqrt(n);
    $("bigNum").innerHTML = `${pct(f)}<small> %${n > 2 && isFinite(unc) ? ` ± ${(unc * 100).toFixed(1)}` : ""}</small>`;
    $("bigNum").className = "bignum l" + v.level;
    $("verdict").textContent = n < N ? `Settling… (${n}/${N} frames)` : v.text;
    $("verdict").className = "verdict " + (n < N ? "muted" : "l" + v.level);
    const adv = $("advice");
    afterCollimate(f, n, N, null);
    if (n < Math.min(N, 3)) { adv.innerHTML = "Collecting frames – hold still…"; return; }
    if (f < 0.02) { adv.innerHTML = "<b>Collimation is excellent.</b> Run the <b>lock-screw check</b> below, then finish with the focused-field check."; announce("star", "Excellent. Leave it there."); return; }
    if (n >= N && f < 2.5 * unc) { adv.innerHTML = `<b>Within the seeing noise.</b> The offset (${pct(f)} %) isn't clearly bigger than its uncertainty (± ${(unc * 100).toFixed(1)} %), so an adjustment now could make things worse. Keep watching; the app averages more frames when the seeing is poor.`; return; }
    if (!calReady()) { adv.innerHTML = "The shadow is off-centre (see the yellow arrow). Run <b>Calibrate bolts</b> once and I'll tell you exactly which bolt to turn and by how much."; return; }
    const rj = rotatedJ(S.cal);
    const p = Core.prescribe(rj.J, m, { gain: S.settings.gain, names: BOLTS });
    if (n >= N) announce("star", `Bolt ${p.single.name}, ${Core.spokenTurn(p.single.turns)}.`);
    const combo = p.combo.filter((c) => c.turns).map((c) => `Bolt ${c.name}: ${Core.fmtTurn(c.turns)}`);
    adv.innerHTML = (n < N ? `<span class="muted">Provisional – still averaging.</span><br>` : "") +
      `<b>Turn bolt ${p.single.name} ${Core.fmtTurn(p.single.turns)}</b>` +
      (combo.length > 1 ? `<div class="muted" style="font-size:17px;margin-top:6px">Or, more precisely: ${combo.join(" · ")}</div>` : "") +
      `<div class="muted" style="font-size:16px;margin-top:6px">Recentre the star if it moves, then press "I've adjusted".</div>` +
      (rj.note ? `<div class="muted" style="font-size:15px;margin-top:4px">${rj.note}</div>` : "");
  }
  $("btnAdjusted").onclick = () => { S.hist = []; S.loggedCycle = false; if (S.series.length) S.series[S.series.length - 1].mark = true; renderCollimate(); };

  // single-file analysis
  async function readFits(file) { return Core.parseFITS(await file.arrayBuffer()); }
  $("fileDonut").onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { handleFrame(await readFits(f), f.name); } catch (err) { toast("Couldn't read " + f.name + ": " + err.message); }
    e.target.value = "";
  };

  // ------------------------------------------------------------------ NINA folder watching
  const FITS_RE = /\.(fits?|fts)$/i;
  async function scanDir(dir, path, depth, out, re = FITS_RE) {
    for await (const [name, h] of dir.entries()) {
      const p = path + "/" + name;
      if (h.kind === "file") { if (re.test(name)) out.push([p, h]); }
      else if (depth < S.settings.depth) await scanDir(h, p, depth + 1, out, re);
    }
  }
  async function connect(handle) {
    stopDemo(); if (typeof apiStop === "function") apiStop(true);
    S.dir = handle; S.seen = new Map(); S.hist = []; S.series = []; S.frames = 0; S.last = null;
    setStatus("Scanning " + handle.name + "…", "");
    const found = []; const t0 = performance.now();
    await scanDir(handle, "", 0, found);
    for (const [p] of found) S.seen.set(p, -1);
    const dt = performance.now() - t0;
    setStatus(`Watching ${handle.name} · ${found.length} existing files ignored`, "live");
    if (dt > 1500) toast(`Scanning this folder takes ${(dt / 1000).toFixed(1)} s – pick a more specific folder (e.g. tonight's) for a snappier live view.`, 8000);
    $("btnReconnect").style.display = "none";
    startPolling();
  }
  function startPolling() {
    clearInterval(S.pollTimer);
    S.pollTimer = setInterval(poll, S.settings.poll);
  }
  async function poll() {
    if (S.scanning || !S.dir || S.replaying) return;
    S.scanning = true;
    try {
      const found = [];
      await scanDir(S.dir, "", 0, found);
      const fresh = [];
      for (const [p, h] of found) {
        const st = S.seen.get(p);
        if (st === -1 || st >= 4) continue;
        try { const f = await h.getFile(); fresh.push({ p, f }); } catch { /* vanished */ }
      }
      fresh.sort((a, b) => a.f.lastModified - b.f.lastModified);
      // live view only needs the newest frames; calibration wants every frame
      const todo = S.collector ? fresh : fresh.slice(-2);
      for (const { p } of fresh) if (!todo.find((t) => t.p === p)) S.seen.set(p, -1);
      for (const { p, f } of todo) {
        if (Date.now() - f.lastModified < 250) continue; // still being written
        try {
          const img = Core.parseFITS(await f.arrayBuffer());
          S.seen.set(p, -1);
          handleFrame(img, f.name);
          setStatus(`Watching ${S.dir.name} · last: ${f.name}`, "live");
          await tick();
        } catch (err) {
          const k = (S.seen.get(p) || 0) + 1; S.seen.set(p, k);
          if (k >= 4) toast("Skipped " + f.name + ": " + err.message);
        }
      }
    } catch (err) {
      setStatus("Lost access to folder – click Connect again", "");
      clearInterval(S.pollTimer); S.dir = null;
    } finally { S.scanning = false; }
  }

  // remember the folder between sessions (IndexedDB holds the handle)
  const idb = {
    open() { return new Promise((res, rej) => { const r = indexedDB.open("collimator", 1); r.onupgradeneeded = () => r.result.createObjectStore("kv"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
    async get(k) { const db = await this.open(); return new Promise((res) => { const r = db.transaction("kv").objectStore("kv").get(k); r.onsuccess = () => res(r.result); r.onerror = () => res(null); }); },
    async set(k, v) { const db = await this.open(); return new Promise((res) => { const t = db.transaction("kv", "readwrite"); t.objectStore("kv").put(v, k); t.oncomplete = res; t.onerror = res; }); },
  };
  $("btnConnect").onclick = async () => {
    if (!window.showDirectoryPicker) { toast("This browser can't watch folders. Use \"Connect via NINA API\" instead (works in Firefox), or open the app in Edge/Chrome.", 9000); return; }
    try {
      const h = await window.showDirectoryPicker({ id: "nina", mode: "read" });
      try { await idb.set("dir", h); } catch { /* not critical */ }
      await connect(h);
    } catch (err) { if (err.name !== "AbortError") toast("Couldn't open folder: " + err.message); }
  };
  (async () => {
    try {
      const h = await idb.get("dir");
      if (h) {
        const b = $("btnReconnect"); b.textContent = "Reconnect: " + h.name; b.style.display = "";
        b.onclick = async () => { if ((await h.requestPermission({ mode: "read" })) === "granted") connect(h); };
      }
    } catch { /* first run */ }
  })();

  // ------------------------------------------------------------------ demo mode (simulated scope)
  function startDemo(restart) {
    if (!restart) {
      apiStop(true);
      clearInterval(S.pollTimer); S.dir = null;
      const rot = Math.random() * 2 * Math.PI, flip = Math.random() < 0.5 ? -1 : 1;
      const ang = [90, 210, 330].map((a) => flip * (a * Math.PI / 180) + rot);
      S.demo = { off: [0.07, -0.045], J: [ang.map((a) => 0.16 * Math.cos(a)), ang.map((a) => 0.16 * Math.sin(a))], n: 0 };
      S.hist = []; S.series = []; S.frames = 0;
      document.body.classList.add("demo");
      $("btnDemo").textContent = "Stop demo";
      renderDemoBolts();
    }
    clearInterval(S.demo.timer);
    S.demo.timer = setInterval(() => {
      const R = 40, d = S.demo, seeing = 0.012;
      const off = [(d.off[0] + seeing * Core.gauss(Math.random)) * R, (d.off[1] + seeing * Core.gauss(Math.random)) * R];
      const img = Core.synthDonut({ w: 480, h: 360, R, offset: off, seed: ++d.n, seeing: 1.3 + Math.random() * 0.8, cx: 240 + Core.gauss(Math.random), cy: 180 + Core.gauss(Math.random) });
      handleFrame(img, `demo_${String(d.n).padStart(4, "0")}.fits`);
    }, 700);
    setStatus("Demo mode – simulated Quattro", "demo");
  }
  function stopDemo() {
    if (!S.demo) return;
    clearInterval(S.demo.timer); S.demo = null;
    document.body.classList.remove("demo"); $("btnDemo").textContent = "Demo mode";
    S.hist = []; S.series = []; S.frames = 0; S.last = null; renderCollimate();
    setStatus("Not connected", "");
  }
  function demoTurn(bolt, turns) {
    if (!S.demo) return;
    S.demo.off = [S.demo.off[0] + S.demo.J[0][bolt] * turns, S.demo.off[1] + S.demo.J[1][bolt] * turns];
  }
  function renderDemoBolts() {
    $("demoBolts").innerHTML = BOLTS.map((b, i) => `<div><b>Bolt ${b}</b><br>
      <button data-b="${i}" data-t="-0.0625">↺ 1/16</button><button data-b="${i}" data-t="0.0625">↻ 1/16</button></div>`).join("");
    $("demoBolts").querySelectorAll("button").forEach((btn) => btn.onclick = () => demoTurn(+btn.dataset.b, +btn.dataset.t));
  }
  $("btnDemo").onclick = () => (S.demo ? stopDemo() : startDemo());

  // ------------------------------------------------------------------ calibration
  const calReady = () => !!(S.cal && S.cal.J && S.cal.J.flat().every(isFinite));
  function renderCalTable() {
    if (!calReady()) { $("calTable").innerHTML = "None yet – bolt instructions are unavailable until you calibrate."; return; }
    const J = S.cal.J;
    $("calTable").innerHTML = `<table><tr><th>Bolt</th><th>Shadow moves per ¼ turn clockwise</th><th>Direction</th></tr>` +
      BOLTS.map((b, i) => {
        const mx = J[0][i] * 0.25, my = J[1][i] * 0.25, ang = (Math.atan2(my, mx) * 180) / Math.PI;
        return `<tr><td>${b}</td><td>${(Math.hypot(mx, my) * 100).toFixed(1)} % of radius</td><td><span style="display:inline-block;font-size:26px;color:var(--yellow);transform:rotate(${ang}deg)">➜</span></td></tr>`;
      }).join("") + `</table><div class="muted" style="margin-top:6px">Calibrated ${new Date(S.cal.date).toLocaleString()} with a ${Core.fmtTurn(S.cal.turn).replace(" clockwise", "")} test.</div>`;
  }
  function feedCollector(res) {
    const c = S.collector; c.tries++;
    if (res.ok) c.vals.push([res.nx, res.ny]);
    $("calProgress").style.width = (100 * c.vals.length) / c.need + "%";
    $("calProgressText").textContent = `Measuring: ${c.vals.length}/${c.need} good frames` + (res.ok ? "" : ` · last frame: ${res.message}`);
    if (c.onProgress) c.onProgress(c.vals.length / c.need, `Measuring: ${c.vals.length}/${c.need} good frames` + (res.ok ? "" : ` · last frame: ${res.message}`));
    if (c.vals.length >= c.need || c.tries >= c.need * 4) {
      S.collector = null;
      if (c.vals.length < Math.max(2, c.need / 2)) c.reject(new Error("Too few good frames – check the star is centred, defocused and not saturated."));
      else { const m = mean(c.vals), sd = std(c.vals, m); c.resolve({ m, sd, se: sd.map((x) => x / Math.sqrt(c.vals.length)) }); }
    }
  }
  const measure = (onProgress) => new Promise((resolve, reject) => {
    if (!S.dir && !S.demo) { reject(new Error("Connect your NINA folder (or start Demo mode) first.")); return; }
    S.collector = { need: S.settings.average, vals: [], tries: 0, resolve, reject, onProgress };
  });

  function wizSteps(turn) {
    const t = Core.fmtTurn(turn).replace(" clockwise", "");
    const steps = [{ kind: "base", label: "Measure starting position", text: "Centre a defocused star and keep NINA looping. Click <b>Measure</b>." }];
    BOLTS.forEach((b, i) => {
      steps.push({ kind: "turn", bolt: i, label: `Bolt ${b}: turn and measure`, text: `Turn <b>bolt ${b}</b> by <b>${t} CLOCKWISE</b> (viewed from behind). Recentre the star if it moved, then click <b>Measure</b>.` });
      steps.push({ kind: "undo", bolt: i, label: `Bolt ${b}: turn back`, text: `Now turn <b>bolt ${b}</b> back <b>${t} ANTICLOCKWISE</b>, recentre the star, then click <b>Measure</b>.` });
    });
    return steps;
  }
  function renderWizard() {
    const W = S.wiz;
    $("btnCalStart").style.display = W ? "none" : "";
    $("btnCalAction").style.display = W ? "" : "none";
    $("btnCalCancel").style.display = W ? "" : "none";
    if (!W) { $("calSteps").innerHTML = ""; return; }
    $("calSteps").innerHTML = W.steps.map((s, i) => `<li class="${i < W.i ? "done" : i === W.i ? "cur" : ""}">${i < W.i ? "✓" : i === W.i ? "▶" : "•"} ${s.label}</li>`).join("");
    $("calInstruction").innerHTML = W.steps[W.i].text + (W.note ? `<div class="warn" style="font-size:17px;margin-top:8px">${W.note}</div>` : "");
    $("btnCalAction").disabled = W.busy;
    $("btnCalAction").textContent = W.busy ? "Measuring…" : "Measure";
  }
  $("btnCalStart").onclick = () => {
    if (!S.dir && !S.demo) { toast("Connect your NINA folder (or start Demo mode) first."); return; }
    const turn = S.settings.turn;
    S.wiz = { steps: wizSteps(turn), i: 0, turn, J: [[NaN, NaN, NaN], [NaN, NaN, NaN]], base: null, busy: false };
    renderWizard();
  };
  $("btnCalCancel").onclick = () => { S.wiz = null; S.collector = null; $("calProgress").style.width = "0"; $("calProgressText").textContent = ""; $("calInstruction").textContent = "Calibration cancelled."; renderWizard(); };
  $("btnCalAction").onclick = async () => {
    const W = S.wiz; if (!W || W.busy) return;
    const step = W.steps[W.i];
    if (S.demo && step.kind === "turn") demoTurn(step.bolt, W.turn);
    if (S.demo && step.kind === "undo") demoTurn(step.bolt, -W.turn);
    W.busy = true; W.note = ""; renderWizard();
    try {
      const { m, sd } = await measure();
      if (step.kind === "base" || step.kind === "undo") W.base = { m, sd };
      if (step.kind === "turn") {
        const dx = m[0] - W.base.m[0], dy = m[1] - W.base.m[1];
        W.J[0][step.bolt] = dx / W.turn; W.J[1][step.bolt] = dy / W.turn;
        const noise = 2 * Math.max(...sd, ...W.base.sd);
        if (Math.hypot(dx, dy) < noise) W.note = "That movement was close to the seeing noise. Consider a bigger test turn (Settings) or averaging more frames.";
      }
      W.i++;
      if (W.i >= W.steps.length) {
        S.cal = { J: W.J, turn: W.turn, date: Date.now(), rot: currentRotation() };
        logHistory({ type: "cal", what: "Primary bolts (star)" });
        store.set("cal", S.cal); S.wiz = null;
        $("calProgress").style.width = "0"; $("calProgressText").textContent = "";
        $("calInstruction").innerHTML = "<b>Calibration saved.</b> Go to the <b>Collimate</b> tab for bolt-by-bolt instructions.";
        renderCalTable();
      }
    } catch (err) { W.note = err.message; }
    if (S.wiz) S.wiz.busy = false;
    renderWizard(); renderCollimate();
  };
  $("btnCalClear").onclick = () => { if (confirm("Clear the saved calibration?")) { S.cal = null; store.set("cal", null); renderCalTable(); renderCollimate(); } };
  $("btnCalExport").onclick = () => {
    if (!calReady()) { toast("Nothing to export yet."); return; }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(S.cal, null, 2)], { type: "application/json" }));
    a.download = "collimation-calibration.json"; a.click();
  };
  $("fileCal").onchange = async (e) => {
    try { const c = JSON.parse(await e.target.files[0].text()); if (!c.J || c.J.length !== 2) throw new Error("not a calibration file"); S.cal = c; store.set("cal", c); renderCalTable(); renderCollimate(); toast("Calibration imported."); }
    catch (err) { toast("Import failed: " + err.message); }
    e.target.value = "";
  };

  // ------------------------------------------------------------------ field check
  async function runField(img, name) {
    $("fieldSummary").textContent = "Analysing " + name + "…"; await tick(); await new Promise((r) => setTimeout(r, 30));
    const t0 = performance.now();
    const stars = Core.measureStars(img, { saturation: S.settings.saturation });
    const rep = Core.analyseField(stars, img.w, img.h);
    drawField(img, stars, rep);
    onFieldReport(rep, img, name);
    const sc = S.settings.scale, fmt = (v) => (isFinite(v) ? `${v.toFixed(2)} px<br><span class="muted">${(v * sc).toFixed(2)}″</span>` : "–");
    $("fieldSummary").innerHTML = `<b>${name}</b><br>${rep.n} stars measured in ${((performance.now() - t0) / 1000).toFixed(1)} s` +
      (isFinite(rep.centre) ? `<br>Centre FWHM <b>${rep.centre.toFixed(2)} px = ${(rep.centre * sc).toFixed(2)}″</b> · corner spread <b>${rep.tiltPct.toFixed(0)} %</b>` +
        (isFinite(rep.radial) ? ` · radial score <b>${rep.radial.toFixed(2)}</b>` : "") : "");
    $("fieldGrid").innerHTML = rep.gridFwhm.length ? rep.gridFwhm.flatMap((row, j) => row.map((v, i) => `<div><b>${isFinite(v) ? v.toFixed(2) : "–"}</b><span class="muted">px · e ${isFinite(rep.gridEcc[j][i]) ? rep.gridEcc[j][i].toFixed(2) : "–"}</span></div>`)).join("") : "";
    $("fieldDiag").innerHTML = rep.diagnosis.map((d) => `<li>${d}</li>`).join("");
  }
  function drawField(img, stars, rep) {
    const cv = $("fieldCanvas"), b = Math.max(1, Math.ceil(img.w / 1200));
    const t = b > 1 ? Core.bin(img.data, img.w, img.h, b) : img;
    cv.width = t.w; cv.height = t.h;
    const ctx = cv.getContext("2d"), [lo, hi] = percentileStretch(t.data, 5, 99.5);
    ctx.drawImage(stretchToCanvas(t.data, t.w, t.h, lo, lo + (hi - lo) * 0.6), 0, 0);
    ctx.strokeStyle = "rgba(106,168,255,.4)"; ctx.lineWidth = 1;
    for (const f of [1 / 3, 2 / 3]) { ctx.beginPath(); ctx.moveTo(f * t.w, 0); ctx.lineTo(f * t.w, t.h); ctx.moveTo(0, f * t.h); ctx.lineTo(t.w, f * t.h); ctx.stroke(); }
    const L = 0.05 * t.w; ctx.strokeStyle = "#ff9d3b"; ctx.lineWidth = 2;
    for (const s of stars) {
      const x = s.x / b, y = s.y / b, dx = Math.cos(s.angle) * s.ecc * L / 2, dy = Math.sin(s.angle) * s.ecc * L / 2;
      ctx.beginPath(); ctx.moveTo(x - dx, y - dy); ctx.lineTo(x + dx, y + dy); ctx.stroke();
    }
    // frame centre + coma centre
    const cx = t.w / 2, cy = t.h / 2;
    ctx.strokeStyle = "#3fd5e6"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(cx - 18, cy); ctx.lineTo(cx + 18, cy); ctx.moveTo(cx, cy - 18); ctx.lineTo(cx, cy + 18); ctx.stroke();
    const c = rep && rep.coma;
    if (c && c.usable) {
      const px = c.cxPix / b, py = c.cyPix / b;
      ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(px, py, 0.03 * t.w, 0, 2 * Math.PI); ctx.stroke();
      ctx.setLineDash([6, 6]); ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(px, py); ctx.stroke(); ctx.setLineDash([]);
    }
  }
  async function fieldFromFile(f) { try { await runField(await readFits(f), f.name); } catch (err) { toast("Couldn't read " + f.name + ": " + err.message); } }
  $("fileField").onchange = (e) => { if (e.target.files[0]) fieldFromFile(e.target.files[0]); e.target.value = ""; };
  $("btnFieldLatest").onclick = () => { if (!S.last) toast("No frame received yet."); else runField(S.last.img, S.last.name); };

/*__DAY__*/
/*__EXTRAS__*/
  // drag & drop
  function dropZone(id, handler) {
    const z = $(id);
    z.addEventListener("dragover", (e) => { e.preventDefault(); z.classList.add("over"); });
    z.addEventListener("dragleave", () => z.classList.remove("over"));
    z.addEventListener("drop", (e) => { e.preventDefault(); z.classList.remove("over"); const f = e.dataTransfer.files[0]; if (f) handler(f); });
  }
  dropZone("dropField", fieldFromFile);
  dropZone("dropSec", (f) => dayFromFile(f));

  // ------------------------------------------------------------------ init
  renderCalTable(); renderCollimate(); renderWizard(); renderDay(); renderDayWizard(); initExtras(); initFocuser(); initMount();
  window.addEventListener("resize", () => {});
})();
