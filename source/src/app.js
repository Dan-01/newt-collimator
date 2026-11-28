/* Collimation Assistant - UI */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const BOLTS = ["A", "B", "C"];
  const DEFAULTS = { average: 8, gain: 0.7, turn: 0.125, saturation: 65535, arrow: 8, scale: 1.16, depth: 3, poll: 1000,
    autoAvg: 1, voice: 1, beeps: 1, defocusSteps: 300, defocusDir: 1, targetDonutR: 40, refocusAF: 0, ninaHost: "localhost", ninaPort: 1888, donutExp: 2, fieldExp: 15, gainNina: "", camAngle: "", rotSign: 1, tiltScrews: 3 };

  // Demo and simulated runs must never overwrite real calibrations or logs.
  const PROTECTED = new Set(["cal", "history", "drift", "dayRef", "calSec", "calPriDay", "calComa", "calTilt", "calMount", "focusPos", "focusStepsPerPx"]);
  const simulating = () => !!(window.App && (window.App.demo || (window.App.day && window.App.day.sim)));
  const store = {
    get(k, d) { try { const v = localStorage.getItem("collim." + k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) {
      if (PROTECTED.has(k) && simulating()) return; // nothing from Demo mode is saved
      try { localStorage.setItem("collim." + k, JSON.stringify(v)); } catch { /* storage unavailable */ }
    },
  };
  // theme colour for canvas drawing (follows the night theme)
  const col = (n) => getComputedStyle(document.documentElement).getPropertyValue("--" + n).trim() || "#ffffff";
  const isNight = () => document.documentElement.classList.contains("night");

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
  // Messages: a dismissible toast (announced to screen readers) plus a log you can reopen
  // from the status pill, so nothing important vanishes while you're at the scope.
  S.messages = [];
  function toast(msg, ms = 5000, err = /couldn|can't|lost|fail|unavailable|refused|error|no new frame|skipped/i.test(msg)) {
    const t = $("toast"); $("toastText").textContent = msg; t.classList.toggle("err", err); t.style.display = "flex";
    S.messages.unshift({ t: Date.now(), msg, err }); S.messages.length = Math.min(S.messages.length, 40);
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.style.display = "none"), err ? Math.max(ms, 12000) : ms);
  }
  $("toastClose").onclick = () => ($("toast").style.display = "none");
  $("status").onclick = () => {
    $("msgLog").innerHTML = S.messages.length ? S.messages.map((m) => `<div style="margin:6px 0">${new Date(m.t).toLocaleTimeString()} – <span class="${m.err ? "warn" : ""}">${m.msg}</span></div>`).join("") : "No messages yet.";
    $("dlgMessages").showModal();
  };
  $("status").onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("status").click(); } };
  function setStatus(text, kind) {
    $("statusText").textContent = text;
    $("statusDot").className = "dot" + (kind ? " " + kind : "");
    if (kind === "bad") toast(text, 12000, true);
  }
  // in-app confirm (native confirm() is a bright OS box that ruins dark adaptation)
  function askConfirm(text, okLabel = "OK", danger = false) {
    return new Promise((resolve) => {
      const d = $("dlgConfirm"); $("confirmText").textContent = text;
      $("btnConfirmOk").textContent = okLabel; $("btnConfirmOk").className = danger ? "danger" : "primary";
      const done = (v) => { d.close(); resolve(v); };
      $("btnConfirmOk").onclick = () => done(true); $("btnConfirmCancel").onclick = () => done(false);
      d.oncancel = () => resolve(false);
      d.showModal(); $("btnConfirmCancel").focus();
    });
  }
  window.askConfirm = askConfirm;
  const pct = (v) => (isFinite(v) ? (v * 100).toFixed(1) : "—");
  const NODATA = `<span class="nodata">— <small>no reading</small></span>`;
  const tick = () => new Promise((r) => setTimeout(r, 0));

  // tabs (ARIA tablist, arrow keys move between tabs)
  const tabButtons = () => [...document.querySelectorAll('nav [role="tab"]')];
  function showTab(name) {
    tabButtons().forEach((x) => { const on = x.dataset.tab === name; x.classList.toggle("active", on); x.setAttribute("aria-selected", on); x.tabIndex = on ? 0 : -1; });
    document.querySelectorAll("main section").forEach((s) => s.classList.toggle("active", s.id === "tab-" + name));
    const b = $("tabbtn-" + name); if (b) b.dispatchEvent(new CustomEvent("tabshown"));
  }
  window.showTab = showTab;
  tabButtons().forEach((b) => {
    b.addEventListener("click", () => showTab(b.dataset.tab));
    b.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      const tb = tabButtons(), i = tb.indexOf(b), n = tb[(i + (e.key === "ArrowRight" ? 1 : tb.length - 1)) % tb.length];
      showTab(n.dataset.tab); n.focus(); e.preventDefault();
    });
  });

  // night mode
  function setNight(on) {
    document.documentElement.classList.toggle("night", on);
    store.set("night", on);
    document.documentElement.style.setProperty("--nightdim", S.settings.nightBright || 1);
    $("btnNight").setAttribute("aria-pressed", on);
    // redraw canvases in the new palette
    try { renderCollimate(); if (S.last) { drawDonut(S.last.res, "calDonutCanvas"); drawStarPosition(); } } catch { /* before init */ }
  }
  $("btnNight").onclick = () => setNight(!isNight());

  // settings
  const setMap = { setAverage: "average", setGain: "gain", setTurn: "turn", setSat: "saturation", setArrow: "arrow", setScale: "scale", setDepth: "depth", setPoll: "poll",
    setAutoAvg: "autoAvg", setDefocusSteps: "defocusSteps", setDefocusDir: "defocusDir", setDonutR: "targetDonutR", setRefocusAF: "refocusAF", setVoice: "voice", setBeeps: "beeps", setNinaHost: "ninaHost", setNinaPort: "ninaPort", setDonutExp: "donutExp", setFieldExp: "fieldExp", setGainNina: "gainNina",
    setCamAngle: "camAngle", setRotSign: "rotSign", setTiltScrews: "tiltScrews", setNightBright: "nightBright" };
  const TEXT_SETTINGS = new Set(["ninaHost", "gainNina", "camAngle"]);
  $("btnSettings").onclick = () => { for (const [id, k] of Object.entries(setMap)) $(id).value = S.settings[k]; $("dlgSettings").showModal(); };
  $("btnSetCancel").onclick = () => $("dlgSettings").close();
  $("btnSetSave").onclick = () => {
    // validate everything first; flag bad fields instead of silently dropping them
    const ZERO_OK = ["rotSign", "voice", "beeps", "autoAvg", "defocusDir", "refocusAF"], bad = [];
    for (const [id, k] of Object.entries(setMap)) {
      const el = $(id); if (!el) continue; el.classList.remove("invalid");
      if (TEXT_SETTINGS.has(k)) continue;
      const v = Number(el.value);
      if (!isFinite(v) || !(v > 0 || ZERO_OK.includes(k)) || (k === "nightBright" && (v < 0.2 || v > 1))) { el.classList.add("invalid"); bad.push(el); }
    }
    if (bad.length) { bad[0].closest("details").open = true; bad[0].focus(); toast(`${bad.length} setting${bad.length > 1 ? "s need" : " needs"} a valid number (highlighted).`, 6000, true); return; }
    for (const [id, k] of Object.entries(setMap)) { const el = $(id); if (!el) continue; S.settings[k] = TEXT_SETTINGS.has(k) ? el.value.trim() : Number(el.value); }
    store.set("settings", S.settings); $("dlgSettings").close();
    setNight(isNight());
    if (S.dir) startPolling(); if (S.demo) startDemo(true);
    renderCollimate();
  };

  // ------------------------------------------------------------------ image drawing
  function stretchToCanvas(data, w, h, lo, hi) {
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const ctx = c.getContext("2d"), id = ctx.createImageData(w, h);
    const night = isNight(), cap = night ? 160 * (S.settings.nightBright || 1) : 255; // night: red only, capped brightness
    const k = cap / Math.max(hi - lo, 1e-6);
    for (let i = 0; i < w * h; i++) {
      const v = Math.max(0, Math.min(cap, (data[i] - lo) * k));
      id.data[4 * i] = v; id.data[4 * i + 1] = id.data[4 * i + 2] = night ? 0 : v; id.data[4 * i + 3] = 255;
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
    ctx.fillStyle = col("text"); ctx.font = "600 26px Segoe UI, sans-serif"; ctx.textAlign = "center";
    wrapText(ctx, msg, W / 2, H / 2 - 6, W - 60, 32);
  }
  function wrapText(ctx, text, x, y, maxW, lh) {
    const words = text.split(" "); let line = "", lines = [];
    for (const w of words) { const t = line ? line + " " + w : w; if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t; }
    lines.push(line);
    lines.forEach((l, i) => ctx.fillText(l, x, y + (i - (lines.length - 1) / 2) * lh));
  }

  function placeholder(ctx, W, H, text) {
    ctx.save(); ctx.strokeStyle = col("line"); ctx.lineWidth = 3; ctx.setLineDash([10, 10]);
    const r = Math.min(W, H) * 0.22;
    ctx.beginPath(); ctx.arc(W / 2, H / 2 - 30, r, 0, 2 * Math.PI); ctx.stroke();
    ctx.beginPath(); ctx.arc(W / 2, H / 2 - 30, r * 0.4, 0, 2 * Math.PI); ctx.stroke(); ctx.restore();
    ctx.fillStyle = col("muted"); ctx.font = "24px Segoe UI, sans-serif"; ctx.textAlign = "center";
    wrapText(ctx, text, W / 2, H / 2 + r + 20, W - 80, 30); ctx.textAlign = "left";
  }
  function drawDonut(res, canvasId = "donutCanvas") {
    const cv = $(canvasId), ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
    ctx.fillStyle = col("canvasbg"); ctx.fillRect(0, 0, W, H);
    if (!res) { placeholder(ctx, W, H, S.dir || S.x?.api?.on ? "Connected – waiting for the first frame" : "No frames yet. Connect NINA on the Setup tab, or try Demo."); return; }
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
      drawCircle(ctx, X(res.outer.cx), Y(res.outer.cy), res.outer.r * s, col("cyan"), 2);
      ctx.strokeStyle = col("cyan"); ctx.lineWidth = 1.5; const cx = X(res.outer.cx), cy = Y(res.outer.cy);
      ctx.beginPath(); ctx.moveTo(cx - 14, cy); ctx.lineTo(cx + 14, cy); ctx.moveTo(cx, cy - 14); ctx.lineTo(cx, cy + 14); ctx.stroke();
    }
    if (!res.ok) { canvasMessage(ctx, W, H, res.message); return; }
    ctx.setLineDash([8, 6]); drawCircle(ctx, X(res.inner.cx), Y(res.inner.cy), res.inner.r * s, col("orange"), 2.5); ctx.setLineDash([]);
    const g = S.settings.arrow;
    drawArrow(ctx, X(res.outer.cx), Y(res.outer.cy), X(res.outer.cx + g * res.dx), Y(res.outer.cy + g * res.dy), col("yellow"));
    ctx.fillStyle = col("muted"); ctx.font = "18px Segoe UI, sans-serif"; ctx.textAlign = "left";
    ctx.fillText(`This frame: ${pct(res.offsetFrac)} %   ·   arrow ×${g}`, 12, H - 14);
  }

  // whole-frame map: where the star sits relative to the centre (for recentring)
  function drawStarPosition() {
    const cv = $("calPosCanvas"), ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
    ctx.fillStyle = col("canvasbg"); ctx.fillRect(0, 0, W, H);
    const L = S.last, txt = $("calPosText");
    if (!L) { txt.textContent = "Waiting for frames…"; return; }
    const iw = L.img.w, ih = L.img.h, s = Math.min((W - 20) / iw, (H - 20) / ih);
    const ox = (W - iw * s) / 2, oy = (H - ih * s) / 2, cx = ox + (iw * s) / 2, cy = oy + (ih * s) / 2;
    ctx.strokeStyle = col("line"); ctx.lineWidth = 2; ctx.strokeRect(ox, oy, iw * s, ih * s);
    // same tolerance the analysis uses: 10 % of the frame width/height
    ctx.strokeStyle = col("good"); ctx.setLineDash([6, 5]); ctx.beginPath(); ctx.ellipse(cx, cy, 0.1 * iw * s, 0.1 * ih * s, 0, 0, 2 * Math.PI); ctx.stroke(); ctx.setLineDash([]);
    ctx.strokeStyle = col("cyan"); ctx.beginPath(); ctx.moveTo(cx - 12, cy); ctx.lineTo(cx + 12, cy); ctx.moveTo(cx, cy - 12); ctx.lineTo(cx, cy + 12); ctx.stroke();
    const o = L.res.outer;
    if (!o) { txt.innerHTML = `<span class="warn">No star found</span>`; return; }
    const sx = ox + o.cx * s, sy = oy + o.cy * s, dx = o.cx - iw / 2, dy = o.cy - ih / 2;
    const off = Math.hypot(dx / iw, dy / ih) > 0.1;
    if (off) drawArrow(ctx, sx, sy, sx + (cx - sx) * 0.85, sy + (cy - sy) * 0.85, col("yellow"));
    ctx.fillStyle = off ? col("orange") : col("good"); ctx.beginPath(); ctx.arc(sx, sy, Math.max(6, o.r * s), 0, 2 * Math.PI); ctx.fill();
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
    const cv = $("histCanvas"), ctx = cv.getContext("2d"), W = cv.width, H = cv.height, L = 44;
    ctx.fillStyle = col("canvasbg"); ctx.fillRect(0, 0, W, H);
    const d = S.series.slice(-150);
    const ymax = Math.max(8, ...d.map((p) => p.v * 100)) * 1.1;
    const Y = (v) => H - 14 - (v / ymax) * (H - 28);
    ctx.font = "14px Segoe UI"; ctx.lineWidth = 1;
    for (let g = 0; g <= ymax; g += ymax > 20 ? 10 : ymax > 10 ? 5 : 2) { ctx.strokeStyle = col("panel2"); ctx.beginPath(); ctx.moveTo(L, Y(g)); ctx.lineTo(W, Y(g)); ctx.stroke(); ctx.fillStyle = col("muted"); ctx.fillText(g + " %", 4, Y(g) + 5); }
    for (const [v, c, lab] of [[2, col("good"), "2 % excellent"], [5, col("warn"), "5 % good"]]) {
      ctx.strokeStyle = c; ctx.setLineDash([6, 6]); ctx.beginPath(); ctx.moveTo(L, Y(v)); ctx.lineTo(W, Y(v)); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = c; ctx.textAlign = "right"; ctx.fillText(lab, W - 6, Y(v) - 4); ctx.textAlign = "left";
    }
    if (d.length < 2) return;
    const X = (i) => L + (i / (d.length - 1)) * (W - L - 6);
    ctx.strokeStyle = col("yellow"); ctx.lineWidth = 2;
    d.forEach((p, i) => { if (p.mark) { ctx.beginPath(); ctx.moveTo(X(i), 4); ctx.lineTo(X(i), H - 14); ctx.stroke(); } });
    ctx.strokeStyle = col("accent"); ctx.lineWidth = 2.5; ctx.beginPath();
    d.forEach((p, i) => (i ? ctx.lineTo(X(i), Y(p.v * 100)) : ctx.moveTo(X(i), Y(p.v * 100))));
    ctx.stroke();
  }

  // ------------------------------------------------------------------ frame pipeline
  function analyse(img) { return Core.analyseDonut(img, { saturation: S.settings.saturation }); }

  function handleFrame(img, name) {
    frameArrived();
    S.lastFrameT = Date.now();
    rememberFrame(img, name);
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

  function setMeter(level, on) {
    // 5 segments: bad / adjust / ok / good / excellent, so the state reads by position too
    const segs = [...$("meter").children], lit = on ? [1, 2, 3, 4, 5][level] ?? 0 : 0;
    segs.forEach((el, i) => { el.className = i < lit ? "on m" + Math.min(i, 4) : ""; });
  }
  function showInstruction(p, rj) {
    const t = p.single.turns, frac = Core.fmtTurn(Math.abs(t)).replace(" turn clockwise", "").replace(" turn", "");
    $("instr").style.display = "flex"; $("headline").style.display = "none";
    $("instrBolt").textContent = p.single.name;
    $("instrFrac").textContent = frac;
    $("instrGlyph").textContent = t > 0 ? "↻" : "↺";
    $("instrDir").textContent = (t > 0 ? "CLOCKWISE" : "ANTICLOCKWISE") + " (from behind)";
    const combo = p.combo.filter((c) => c.turns).map((c) => `Bolt ${c.name}: ${Core.fmtTurn(c.turns)}`);
    $("instrMore").style.visibility = combo.length > 1 ? "visible" : "hidden";
    $("instrCombo").textContent = combo.join(" · ") + (rj.note ? ` (${rj.note})` : "");
  }
  function hideInstruction(headline = "", cls = "") {
    $("instr").style.display = "none"; $("instrMore").style.visibility = "hidden"; $("instrMore").open = false;
    const h = $("headline"); h.style.display = ""; h.textContent = headline; h.className = "headline " + cls;
  }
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
    $("settleBar").style.width = Math.min(100, (100 * n) / N) + "%";
    renderShape(res);
    const adv = $("advice");
    if (!n) {
      $("bigNum").innerHTML = NODATA; $("bigNum").className = "bignum";
      setMeter(0, false); hideInstruction(!L ? "Waiting for frames" : res && !res.ok ? "No usable star" : "Measuring…");
      $("verdict").textContent = res && !res.ok ? res.message : L ? "Waiting for a usable frame…" : "Waiting for frames…";
      $("verdict").className = "verdict muted";
      adv.innerHTML = !L ? (S.dir || S.x?.api?.on || S.demo ? "Waiting for the first frame…" : "Waiting for frames. Connect NINA on the <b>Setup</b> tab, or try <b>Demo</b>.") : res && !res.ok ? res.message : "Collecting frames – hold still…";
      updateGlance(); return;
    }
    const m = mean(S.hist), f = Math.hypot(m[0], m[1]), v = Core.verdict(f);
    const sdv = n > 1 ? std(S.hist, m) : [NaN, NaN], unc = Math.hypot(sdv[0], sdv[1]) / Math.sqrt(n);
    $("bigNum").innerHTML = `${pct(f)}<small> %${n > 2 && isFinite(unc) ? ` ± ${(unc * 100).toFixed(1)}` : ""}</small>`;
    $("bigNum").className = "bignum l" + v.level;
    setMeter(f < 0.02 ? 4 : v.level, n >= Math.min(N, 3));
    $("verdict").textContent = n < N ? `Settling… (${n}/${N} frames)` : v.text;
    $("verdict").className = "verdict " + (n < N ? "muted" : "l" + v.level);
    afterCollimate(f, n, N, null);
    $("sumReadings").textContent = S.series.length ? `now ${pct(f)} %` + (S.series.some((x) => x.mark) ? ` · ${S.series.filter((x) => x.mark).length} adjustments this session` : "") : "";
    if (n < Math.min(N, 3)) { hideInstruction("Measuring…"); adv.innerHTML = "Collecting frames – hold still…"; updateGlance(); return; }
    if (f < 0.02) {
      hideInstruction("✓ Excellent", "l3");
      if (n >= N) S.starExcellentAt = Date.now();
      adv.innerHTML = "<b>Collimation is excellent.</b> Run the <b>lock-screw check</b> below, then refocus and finish in <b>Field check</b>.";
      announce("star", "Excellent. Leave it there."); updateGlance(); return;
    }
    if (n >= N && f < 2.5 * unc) { hideInstruction("Hold – within the seeing noise"); adv.innerHTML = `<b>Within the seeing noise.</b> The offset (${pct(f)} %) isn't clearly bigger than its uncertainty (± ${(unc * 100).toFixed(1)} %), so an adjustment now could make things worse. Keep watching; the app averages more frames when the seeing is poor.`; updateGlance(); return; }
    if (!calReady()) { hideInstruction("Calibrate first"); adv.innerHTML = "The shadow is off-centre (see the yellow arrow). Do the one-time <b>2 · Calibrate</b> step and I'll tell you exactly which bolt to turn and by how much."; updateGlance(); return; }
    const rj = rotatedJ(S.cal);
    const p = Core.prescribe(rj.J, m, { gain: S.settings.gain, names: BOLTS });
    if (n >= N) announce("star", `Bolt ${p.single.name}, ${Core.spokenTurn(p.single.turns)}.`);
    showInstruction(p, rj);
    adv.innerHTML = (n < N ? "<b>Provisional</b> – still averaging. " : "") + `Turn bolt ${p.single.name} as shown, recentre the star if it moves, then press <b>I've adjusted</b>.` + (rj.note ? `<div class="muted" style="font-size:15px;margin-top:4px">${rj.note}</div>` : "");
    updateGlance();
  }
  // Glance view: full screen, just the donut and the instruction, for reading from the tube
  function updateGlance() {
    if (!$("glance").classList.contains("open")) return;
    drawDonut(S.last?.res, "glanceCanvas");
    $("glanceInstr").innerHTML = $("instr").style.display === "none" ? `<div class="advice">${$("advice").innerHTML}</div>` : `<div class="instr">${$("instr").innerHTML}</div>`;
    $("glanceNum").innerHTML = $("bigNum").innerHTML; $("glanceNum").className = $("bigNum").className;
    $("glanceVerdict").textContent = $("verdict").textContent; $("glanceVerdict").className = $("verdict").className;
  }
  function toggleGlance(on = !$("glance").classList.contains("open")) { $("glance").classList.toggle("open", on); updateGlance(); }
  $("btnGlance").onclick = () => toggleGlance(true);
  $("glanceClose").onclick = () => toggleGlance(false);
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
    $("btnReconnect").style.display = "none"; $("btnReconnect2").style.display = "none";
    goToNextStep();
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
        const b2 = $("btnReconnect2"); b2.textContent = "Reconnect to " + h.name; b2.style.display = ""; b2.onclick = () => b.click();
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
      $("btnDemo").textContent = "Stop demo"; $("btnDemo").setAttribute("aria-pressed", "true");
      renderDemoBolts();
      goToNextStep();
    }
    clearInterval(S.demo.timer);
    S.demo.timer = setInterval(() => {
      const R = 40, d = S.demo, seeing = 0.012;
      if (S.fieldLive) { // focused-field live mode: simulate an in-focus star field whose coma centre follows the bolts
        const im = Core.synthField({ w: 960, h: 540, n: 260, coma: 5, comaCentre: [d.off[0] * 3, d.off[1] * 3], seed: ++d.n });
        handleFrame(im, `demo_field_${String(d.n).padStart(4, "0")}.fits`); return;
      }
      const off = [(d.off[0] + seeing * Core.gauss(Math.random)) * R, (d.off[1] + seeing * Core.gauss(Math.random)) * R];
      const img = Core.synthDonut({ w: 480, h: 360, R, offset: off, seed: ++d.n, seeing: 1.3 + Math.random() * 0.8, cx: 240 + Core.gauss(Math.random), cy: 180 + Core.gauss(Math.random) });
      handleFrame(img, `demo_${String(d.n).padStart(4, "0")}.fits`);
    }, 700);
    setStatus("Demo mode – simulated Quattro", "demo");
  }
  function stopDemo() {
    if (!S.demo) return;
    clearInterval(S.demo.timer); S.demo = null;
    document.body.classList.remove("demo"); $("btnDemo").textContent = "Demo"; $("btnDemo").setAttribute("aria-pressed", "false");
    restoreRealData();
    S.hist = []; S.series = []; S.frames = 0; S.last = null; renderCollimate();
    setStatus("Not connected", "");
  }
  // Demo mode works on in-memory copies; put the real saved data back afterwards.
  function restoreRealData() {
    S.cal = store.get("cal", null);
    if (S.x) { S.x.history = store.get("history", []); S.x.drift = store.get("drift", []); S.x.comaCal = store.get("calComa", null); S.x.tiltCal = store.get("calTilt", null); }
    try { renderCalTable(); } catch { /* not ready */ }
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
    $("btnCalClear").disabled = !calReady(); $("btnCalExport").disabled = !calReady();
    $("markCalibrate").textContent = calReady() ? " ✓" : "";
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
  const haveSource = () => !!(S.dir || S.demo || S.x?.api?.on || S.replaying);
  const measure = (onProgress) => new Promise((resolve, reject) => {
    if (!haveSource()) { reject(new Error("Connect NINA (folder or API) on the Setup tab, or start Demo mode, first.")); return; }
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
    $("calStepsFold").style.display = W ? "" : "none";
    if (!W) { $("calSteps").innerHTML = ""; renderCalTable(); return; }
    $("calStepsSummary").textContent = `Step ${W.i + 1} of ${W.steps.length} · ${W.steps[W.i].label}`;
    $("calSteps").innerHTML = W.steps.map((s, i) => `<li class="${i < W.i ? "done" : i === W.i ? "cur" : ""}">${i < W.i ? "✓" : i === W.i ? "▶" : "•"} ${s.label}</li>`).join("");
    if (!W.busy) { $("calProgress").style.width = "0"; $("calProgressText").textContent = W.steps[W.i].kind === "base" ? "Waiting for you – click Measure when the star is centred." : `Waiting for you – ${W.steps[W.i].label.toLowerCase()}, then Measure.`; }
    $("calInstruction").innerHTML = W.steps[W.i].text + (W.note ? `<div class="warn" style="font-size:17px;margin-top:8px">${W.note}</div>` : "");
    $("btnCalAction").disabled = W.busy;
    $("btnCalAction").innerHTML = W.busy ? "Measuring…" : "Measure <kbd>Space</kbd>";
  }
  $("btnCalStart").onclick = () => {
    if (!haveSource()) { toast("Connect NINA (folder or API) on the Setup tab, or start Demo mode, first."); return; }
    const turn = S.settings.turn;
    S.wiz = { steps: wizSteps(turn), i: 0, turn, J: [[NaN, NaN, NaN], [NaN, NaN, NaN]], base: null, busy: false, note: S.demo && calReady() ? "Demo mode: this practice calibration won't replace your saved one." : "" };
    renderWizard();
    $("btnCalAction").focus();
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
  $("btnCalClear").onclick = async () => { if (await askConfirm("Clear the saved bolt calibration?\nYou'd need to recalibrate before getting bolt instructions.", "Clear", true)) { S.cal = null; store.set("cal", null); renderCalTable(); renderCollimate(); } };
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
    $("tab-field").classList.add("has-data");
  }
  function drawField(img, stars, rep) {
    const cv = $("fieldCanvas"), b = Math.max(1, Math.ceil(img.w / 1200));
    const t = b > 1 ? Core.bin(img.data, img.w, img.h, b) : img;
    cv.width = t.w; cv.height = t.h;
    const ctx = cv.getContext("2d"), [lo, hi] = percentileStretch(t.data, 5, 99.5);
    ctx.drawImage(stretchToCanvas(t.data, t.w, t.h, lo, lo + (hi - lo) * 0.6), 0, 0);
    ctx.strokeStyle = col("line"); ctx.lineWidth = 1;
    for (const f of [1 / 3, 2 / 3]) { ctx.beginPath(); ctx.moveTo(f * t.w, 0); ctx.lineTo(f * t.w, t.h); ctx.moveTo(0, f * t.h); ctx.lineTo(t.w, f * t.h); ctx.stroke(); }
    const L = 0.05 * t.w; ctx.strokeStyle = col("orange"); ctx.lineWidth = 2;
    for (const s of stars) {
      const x = s.x / b, y = s.y / b, dx = Math.cos(s.angle) * s.ecc * L / 2, dy = Math.sin(s.angle) * s.ecc * L / 2;
      ctx.beginPath(); ctx.moveTo(x - dx, y - dy); ctx.lineTo(x + dx, y + dy); ctx.stroke();
    }
    // frame centre + coma centre
    const cx = t.w / 2, cy = t.h / 2;
    ctx.strokeStyle = col("cyan"); ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(cx - 18, cy); ctx.lineTo(cx + 18, cy); ctx.moveTo(cx, cy - 18); ctx.lineTo(cx, cy + 18); ctx.stroke();
    const c = rep && rep.coma;
    if (c && c.usable) {
      const px = c.cxPix / b, py = c.cyPix / b;
      ctx.strokeStyle = col("white"); ctx.lineWidth = 3;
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
  renderCalTable(); renderCollimate(); renderWizard(); renderDay(); renderDayWizard(); initExtras(); initFocuser(); initMount(); initUX(); initMaint(); setNight(isNight());
  window.addEventListener("resize", () => {});
})();
