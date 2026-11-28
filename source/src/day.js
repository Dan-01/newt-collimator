  // ------------------------------------------------------------------ daytime focuser view
  const SEC = ["1", "2", "3"];
  const D = (S.day = {
    hist: [], last: null, ref: store.get("dayRef", null),
    cal: { sec: store.get("calSec", null), pri: store.get("calPriDay", null) },
    stream: null, video: null, grabTimer: null, dir: null, seen: new Map(), pollTimer: null, scanning: false,
    collector: null, wiz: null, busy: false, sim: null,
  });
  const IMG_RE = /\.(jpe?g|png|bmp|fits?|fts)$/i;
  const MAXPX = 800;
  const calOk = (c) => !!(c && c.J && c.J.flat().every(isFinite));
  const sub = (a, b) => (b ? [a[0] - b[0], a[1] - b[1]] : a);

  // --- turn any drawable (video, bitmap, canvas) into a grey Float32 image + a display canvas
  function grab(src, w0, h0) {
    const s = Math.min(1, MAXPX / Math.max(w0, h0)), w = Math.round(w0 * s), h = Math.round(h0 * s);
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const ctx = c.getContext("2d"); ctx.drawImage(src, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data, g = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) g[i] = 0.299 * px[4 * i] + 0.587 * px[4 * i + 1] + 0.114 * px[4 * i + 2];
    return { img: { w, h, data: g }, canvas: c };
  }
  function grayToCanvas(img) {
    const [lo, hi] = percentileStretch(img.data, 0.5, 99.8);
    return stretchToCanvas(img.data, img.w, img.h, lo, hi);
  }
  async function decodeFile(file) {
    if (/\.(fits?|fts)$/i.test(file.name)) {
      let im = Core.parseFITS(await file.arrayBuffer());
      const b = Math.max(1, Math.ceil(Math.max(im.w, im.h) / MAXPX));
      if (b > 1) im = Core.bin(im.data, im.w, im.h, b);
      const c = grayToCanvas(im);
      return grab(c, c.width, c.height);
    }
    const bmp = await createImageBitmap(file);
    return grab(bmp, bmp.width, bmp.height);
  }

  // --- per-frame pipeline
  function dayVectors(r) {
    return { sec: [r.pv[0] / r.outer.r, r.pv[1] / r.outer.r], pri: [r.sv[0] / r.primary.r, r.sv[1] / r.primary.r] };
  }
  function handleDayFrame({ img, canvas }, name) {
    const r = Core.analyseSecondary(img);
    D.last = { r, name, canvas };
    if (r.ok) {
      const v = dayVectors(r);
      D.hist.push(v);
      while (D.hist.length > S.settings.average) D.hist.shift();
      if (D.collector) feedDayCollector(v, null);
    } else if (D.collector) feedDayCollector(null, r.message);
    drawDay(); renderDay();
    return r;
  }
  async function dayFromFile(file) {
    try { D.hist = []; handleDayFrame(await decodeFile(file), file.name); }
    catch (err) { toast("Couldn't read " + file.name + ": " + err.message); }
  }
  $("fileSec").onchange = (e) => { if (e.target.files[0]) dayFromFile(e.target.files[0]); e.target.value = ""; };

  // --- drawing
  function dashedCircle(ctx, x, y, r, col, lw) { ctx.setLineDash([lw * 4, lw * 3]); drawCircle(ctx, x, y, r, col, lw); ctx.setLineDash([]); }
  function drawDay() {
    const L = D.last; if (!L) return;
    const cv = $("secCanvas"), r = L.r, src = L.canvas;
    // zoom in on the secondary when it's small in the frame
    let x0 = 0, y0 = 0, cw = src.width, ch = src.height;
    if (r.outer && r.outer.r * 2.8 < Math.min(cw, ch)) {
      const half = r.outer.r * 1.4;
      x0 = Math.max(0, r.outer.cx - half); y0 = Math.max(0, r.outer.cy - half);
      cw = Math.min(src.width - x0, 2 * half); ch = Math.min(src.height - y0, 2 * half);
    }
    const k = Math.max(1, 700 / Math.max(cw, ch));
    cv.width = Math.round(cw * k); cv.height = Math.round(ch * k);
    const ctx = cv.getContext("2d");
    ctx.drawImage(src, x0, y0, cw, ch, 0, 0, cv.width, cv.height);
    ctx.save(); ctx.scale(k, k); ctx.translate(-x0, -y0);
    const lw = Math.max(1.5, 2.5 / k * (cv.width / 500));
    if (r.outer) drawCircle(ctx, r.outer.cx, r.outer.cy, r.outer.r, col("cyan"), lw);
    if (r.primary) drawCircle(ctx, r.primary.cx, r.primary.cy, r.primary.r, col("lime"), lw);
    if (r.shadow) drawCircle(ctx, r.shadow.cx, r.shadow.cy, r.shadow.r, col("orange"), lw);
    if (r.ok && D.ref) { // where the circles should sit according to the reference
      const px = r.outer.cx + D.ref.sec[0] * r.outer.r, py = r.outer.cy + D.ref.sec[1] * r.outer.r;
      dashedCircle(ctx, px, py, r.primary.r, col("lime"), lw * 0.7);
      dashedCircle(ctx, px + D.ref.pri[0] * r.primary.r, py + D.ref.pri[1] * r.primary.r, r.shadow.r, col("orange"), lw * 0.7);
    }
    ctx.restore();
    if (!r.ok) canvasMessage(ctx, cv.width, cv.height, r.message);
  }
  // --- readouts + instructions
  function moveList(rx, names, word) {
    // secondary: loosen first, then tighten
    const moves = rx.combo.filter((c) => c.turns).sort((a, b) => a.turns - b.turns);
    return moves.map((c) => `${c.turns < 0 ? "Loosen" : "Tighten"} ${word} <b>${names[c.bolt]}</b> by ${Core.fmtTurn(Math.abs(c.turns)).replace(" clockwise", "")}`);
  }
  function renderDay() {
    const n = D.hist.length, N = S.settings.average;
    $("dayInfo").innerHTML = (D.last ? `${D.last.name} · averaging ${n}/${N}` : "No frames yet.") +
      (D.ref ? `<br>Reference saved ${new Date(D.ref.date).toLocaleString()}` : "<br><span class='warn'>No reference saved – the primary reading includes the Quattro's built-in offset.</span>");
    if (!n) {
      for (const k of ["Sec", "Pri"]) { $(`day${k}Num`).innerHTML = "–<small> %</small>"; $(`day${k}Verdict`).textContent = D.last && !D.last.r.ok ? D.last.r.message : ""; }
      $("dayPriAdvice").innerHTML = D.ref ? "" : "Once a star test confirms collimation is excellent, press <b>Save as known-good reference</b>. From then on this panel can check the primary in daylight.";
      return;
    }
    const mSec = sub(mean(D.hist.map((v) => v.sec)), D.ref?.sec), mPri = sub(mean(D.hist.map((v) => v.pri)), D.ref?.pri);
    const fs = Math.hypot(...mSec), fp = Math.hypot(...mPri), vs = Core.verdict(fs), vp = Core.verdict(fp);
    dayAfter(fs, D.ref ? fp : null, n, N);
    const settling = n < N ? ` (settling ${n}/${N})` : "";
    $("daySecNum").innerHTML = `${pct(fs)}<small> %</small>`; $("daySecNum").className = "bignum l" + vs.level; $("daySecNum").style.fontSize = "56px";
    $("daySecVerdict").textContent = vs.text + settling; $("daySecVerdict").className = "verdict l" + vs.level;
    $("dayPriNum").innerHTML = `${pct(fp)}<small> %</small>`; $("dayPriNum").className = "bignum l" + (D.ref ? vp.level : 1); $("dayPriNum").style.fontSize = "56px";
    $("dayPriVerdict").textContent = D.ref ? vp.text + settling : "Shown without a reference – not a verdict";
    $("dayPriVerdict").className = "verdict " + (D.ref ? "l" + vp.level : "muted");

    // secondary advice
    if (fs < 0.02) $("daySecAdvice").innerHTML = "<b>Secondary is well aligned.</b> Leave it alone.";
    else if (!calOk(D.cal.sec)) $("daySecAdvice").innerHTML = "The primary reflection is off-centre in the secondary. Run <b>Calibrate secondary screws</b> below for screw-by-screw instructions.";
    else {
      const rx = Core.prescribe(D.cal.sec.J, mSec, { gain: S.settings.gain, names: SEC, maxTurn: 0.25 });
      const ml = moveList(rx, SEC, "screw");
      if (n >= N && ml.length) announce("day", ml.map((t) => t.replace(/<[^>]+>/g, "")).join(". Then ") + ".");
      $("daySecAdvice").innerHTML = ml.length ? ml.map((t, i) => `${i + 1}. ${t}`).join("<br>") +
        `<div class="muted" style="font-size:15px;margin-top:6px">Small moves. If a screw won't tighten, loosen the others a touch first. Then press "Reset average".</div>` : "Within one step of perfect – leave it.";
    }
    // primary advice
    if (!D.ref) $("dayPriAdvice").innerHTML = "Save a known-good reference after a star test to judge the primary in daylight. Until then, set the secondary here and finish the primary on a star (or an artificial star).";
    else if (fp < 0.02) $("dayPriAdvice").innerHTML = "<b>Primary matches the reference.</b>";
    else if (!calOk(D.cal.pri)) $("dayPriAdvice").innerHTML = "The primary has drifted from the reference. Run <b>Calibrate primary bolts (daytime)</b> below for bolt instructions.";
    else {
      const rx = Core.prescribe(D.cal.pri.J, mPri, { gain: S.settings.gain, names: BOLTS });
      const combo = rx.combo.filter((c) => c.turns).map((c) => `Bolt ${c.name}: ${Core.fmtTurn(c.turns)}`);
      $("dayPriAdvice").innerHTML = `<b>Turn bolt ${rx.single.name} ${Core.fmtTurn(rx.single.turns)}</b>` +
        (combo.length > 1 ? `<div class="muted" style="font-size:16px;margin-top:6px">Or: ${combo.join(" · ")}</div>` : "");
    }
  }
  $("btnDayReset").onclick = () => { D.hist = []; D.logged = false; renderDay(); };
  $("btnDayRef").onclick = async () => {
    if (D.hist.length < 3) { toast("Need a few good frames first."); return; }
    if (!await askConfirm("Save the current view as the known-good reference?\n\nOnly do this right after a star test says collimation is excellent.")) return;
    D.ref = { sec: mean(D.hist.map((v) => v.sec)), pri: mean(D.hist.map((v) => v.pri)), date: Date.now() };
    store.set("dayRef", D.ref); D.hist = []; renderDay(); drawDay(); toast("Reference saved.");
  };
  $("btnDayRefClear").onclick = async () => { if (await askConfirm("Clear the known-good reference?", "Clear", true)) { D.ref = null; store.set("dayRef", null); renderDay(); drawDay(); } };

  // --- sources: live camera, folder of images, simulated (demo)
  function stopDaySources() {
    clearInterval(D.grabTimer); D.grabTimer = null;
    clearInterval(D.pollTimer); D.pollTimer = null; D.dir = null;
    if (D.stream) { D.stream.getTracks().forEach((t) => t.stop()); D.stream = null; }
    if (D.sim) { D.ref = store.get("dayRef", null); D.cal = { sec: store.get("calSec", null), pri: store.get("calPriDay", null) }; document.body.classList.remove("sim"); }
    D.sim = null; D.hist = [];
    $("btnDayCam").textContent = "Start camera";
  }
  async function listCameras() {
    const sel = $("daySource"), cur = sel.value;
    let cams = [];
    try { cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput"); } catch { /* no media API */ }
    sel.innerHTML = `<option value="">Default camera</option>` + cams.map((c, i) => `<option value="${c.deviceId}">${c.label || "Camera " + (i + 1)}</option>`).join("") +
      `<option value="__sim">Simulated focuser view (demo)</option>`;
    if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
  }
  document.querySelector('nav button[data-tab="secondary"]').addEventListener("click", listCameras);
  $("btnDayCam").onclick = async () => {
    if (D.grabTimer) { stopDaySources(); return; }
    stopDaySources();
    const id = $("daySource").value;
    if (id === "__sim") { startDaySim(); return; }
    if (!navigator.mediaDevices?.getUserMedia) { toast("This browser can't access cameras – use Edge or Chrome."); return; }
    try {
      D.stream = await navigator.mediaDevices.getUserMedia({ video: id ? { deviceId: { exact: id } } : true });
      const v = (D.video = document.createElement("video")); v.muted = true; v.playsInline = true; v.srcObject = D.stream; await v.play();
      D.grabTimer = setInterval(() => { if (v.videoWidth) handleDayFrame(grab(v, v.videoWidth, v.videoHeight), "live camera"); }, 700);
      $("btnDayCam").textContent = "Stop camera";
      listCameras(); // labels appear once permission is granted
    } catch (err) {
      toast("Camera unavailable: " + err.message + ". If your guide camera doesn't appear, save frames from its own software and use 'Watch an image folder'.", 9000);
    }
  };
  $("btnDayFolder").onclick = async () => {
    if (!window.showDirectoryPicker) { toast("Folder watching needs Edge or Chrome."); return; }
    try {
      const h = await window.showDirectoryPicker({ id: "dayfolder", mode: "read" });
      stopDaySources(); D.dir = h; D.seen = new Map(); D.hist = [];
      const found = []; await scanDir(h, "", 0, found, IMG_RE);
      found.forEach(([p]) => D.seen.set(p, -1));
      D.pollTimer = setInterval(dayPoll, S.settings.poll);
      toast(`Watching ${h.name} for new images (${found.length} existing ignored).`);
    } catch (err) { if (err.name !== "AbortError") toast(err.message); }
  };
  async function dayPoll() {
    if (D.scanning || !D.dir) return;
    D.scanning = true;
    try {
      const found = []; await scanDir(D.dir, "", 0, found, IMG_RE);
      const fresh = [];
      for (const [p, h] of found) { const st = D.seen.get(p); if (st === -1 || st >= 4) continue; try { fresh.push({ p, f: await h.getFile() }); } catch { /* gone */ } }
      fresh.sort((a, b) => a.f.lastModified - b.f.lastModified);
      const todo = D.collector ? fresh : fresh.slice(-1);
      for (const { p } of fresh) if (!todo.find((t) => t.p === p)) D.seen.set(p, -1);
      for (const { p, f } of todo) {
        if (Date.now() - f.lastModified < 250) continue;
        try { handleDayFrame(await decodeFile(f), f.name); D.seen.set(p, -1); await tick(); }
        catch { D.seen.set(p, (D.seen.get(p) || 0) + 1); }
      }
    } catch { toast("Lost access to the image folder."); stopDaySources(); }
    finally { D.scanning = false; }
  }
  function startDaySim() {
    const rot = Math.random() * 2 * Math.PI, mk = (g, rr) => { const a = [90, 210, 330].map((x) => (x * Math.PI) / 180 + rr); return [a.map((x) => g * Math.cos(x)), a.map((x) => g * Math.sin(x))]; };
    document.body.classList.add("sim");
    D.sim = { sec: [0.06, -0.04], pri: [0.12, 0.03], Js: mk(0.25, rot), Jp: mk(0.3, rot + 1), n: 0 };
    D.grabTimer = setInterval(() => {
      const s = D.sim; if (!s) return;
      const j = () => 0.004 * Core.gauss(Math.random);
      const im = Core.synthFocuser({ sec: [s.sec[0] + j(), s.sec[1] + j()], pri: [s.pri[0] + j(), s.pri[1] + j()], seed: ++s.n });
      handleDayFrame({ img: im, canvas: grayToCanvas(im) }, `simulated #${s.n}`);
    }, 600);
    $("btnDayCam").textContent = "Stop camera";
  }
  function simTurn(kind, idx, turns) {
    const s = D.sim; if (!s) return;
    const J = kind === "sec" ? s.Js : s.Jp, v = kind === "sec" ? s.sec : s.pri;
    v[0] += J[0][idx] * turns; v[1] += J[1][idx] * turns;
    // tilting the secondary also moves where the primary appears to sit
    if (kind === "sec") { s.pri[0] -= 0.5 * J[0][idx] * turns; s.pri[1] -= 0.5 * J[1][idx] * turns; }
  }

  // --- daytime calibration wizard (secondary screws or primary bolts)
  function feedDayCollector(v, msg) {
    const c = D.collector; c.tries++;
    if (v) c.vals.push(v[c.key]);
    $("dayCalProgress").style.width = (100 * c.vals.length) / c.need + "%";
    $("dayCalProgressText").textContent = `Measuring: ${c.vals.length}/${c.need} good frames` + (msg ? ` · last frame: ${msg}` : "");
    if (c.vals.length >= c.need || c.tries >= c.need * 4) {
      D.collector = null;
      if (c.vals.length < Math.max(2, c.need / 2)) c.reject(new Error("Too few good frames – check lighting and that the circles are being found."));
      else { const m = mean(c.vals); c.resolve({ m, sd: std(c.vals, m) }); }
    }
  }
  const dayMeasure = (key) => new Promise((resolve, reject) => {
    if (!D.grabTimer && !D.pollTimer) { reject(new Error("Start the camera (or folder watch) first.")); return; }
    D.collector = { key, need: Math.max(4, Math.round(S.settings.average / 2)), vals: [], tries: 0, resolve, reject };
  });
  function startDayWizard(kind) {
    if (!D.grabTimer && !D.pollTimer) { toast("Start the camera (or folder watch) first."); return; }
    const sec = kind === "sec", names = sec ? SEC : BOLTS;
    const turn = sec ? S.settings.turn / 2 : S.settings.turn, t = Core.fmtTurn(turn).replace(" clockwise", "");
    const steps = [{ kind: "base", label: "Measure starting position", text: "Hold everything still and click <b>Measure</b>." }];
    names.forEach((nm, i) => {
      if (sec) {
        steps.push({ kind: "move", idx: i, sign: -1, label: `Screw ${nm}: loosen and measure`, text: `<b>Loosen</b> secondary screw <b>${nm}</b> by <b>${t}</b> (anticlockwise). Don't touch the centre bolt. Then click <b>Measure</b>.` });
        steps.push({ kind: "undo", idx: i, sign: 1, label: `Screw ${nm}: tighten back`, text: `<b>Tighten</b> screw <b>${nm}</b> back by <b>${t}</b>, then click <b>Measure</b>.` });
      } else {
        steps.push({ kind: "move", idx: i, sign: 1, label: `Bolt ${nm}: turn and measure`, text: `Turn primary <b>bolt ${nm}</b> by <b>${t} CLOCKWISE</b> (viewed from behind), then click <b>Measure</b>.` });
        steps.push({ kind: "undo", idx: i, sign: -1, label: `Bolt ${nm}: turn back`, text: `Turn <b>bolt ${nm}</b> back <b>${t} ANTICLOCKWISE</b>, then click <b>Measure</b>.` });
      }
    });
    D.wiz = { kind, key: sec ? "sec" : "pri", steps, i: 0, turn, J: [[NaN, NaN, NaN], [NaN, NaN, NaN]], base: null, busy: false, note: "" };
    renderDayWizard();
    $("btnDayCalAction").focus();
  }
  function renderDayWizard() {
    const W = D.wiz;
    $("btnDayCalAction").style.display = W ? "" : "none";
    $("btnDayCalCancel").style.display = W ? "" : "none";
    $("btnDayCalSec").disabled = $("btnDayCalPri").disabled = !!W;
    $("dayCalStatus").innerHTML = `Secondary screws: ${calOk(D.cal.sec) ? "<span class='l3'>calibrated</span> " + new Date(D.cal.sec.date).toLocaleDateString() : "not calibrated"}<br>` +
      `Primary bolts (daytime): ${calOk(D.cal.pri) ? "<span class='l3'>calibrated</span> " + new Date(D.cal.pri.date).toLocaleDateString() : "not calibrated"}`;
    $("dayCalStepsFold").style.display = W ? "" : "none";
    if (!W) { $("dayCalSteps").innerHTML = ""; return; }
    $("dayCalStepsSummary").textContent = `Step ${W.i + 1} of ${W.steps.length} · ${W.steps[W.i].label}`;
    $("dayCalSteps").innerHTML = W.steps.map((s, i) => `<li class="${i < W.i ? "done" : i === W.i ? "cur" : ""}">${i < W.i ? "✓" : i === W.i ? "▶" : "•"} ${s.label}</li>`).join("");
    $("dayCalInstruction").innerHTML = W.steps[W.i].text + (W.note ? `<div class="warn" style="font-size:17px;margin-top:8px">${W.note}</div>` : "");
    $("btnDayCalAction").disabled = W.busy; $("btnDayCalAction").textContent = W.busy ? "Measuring…" : "Measure";
  }
  $("btnDayCalSec").onclick = () => startDayWizard("sec");
  $("btnDayCalPri").onclick = () => startDayWizard("pri");
  $("btnDayCalCancel").onclick = () => { D.wiz = null; D.collector = null; $("dayCalProgress").style.width = "0"; $("dayCalProgressText").textContent = ""; $("dayCalInstruction").textContent = "Calibration cancelled."; renderDayWizard(); };
  $("btnDayCalAction").onclick = async () => {
    const W = D.wiz; if (!W || W.busy) return;
    const step = W.steps[W.i];
    if (D.sim && step.kind !== "base") simTurn(W.key, step.idx, step.sign * W.turn);
    W.busy = true; W.note = ""; renderDayWizard();
    try {
      const { m, sd } = await dayMeasure(W.key);
      if (step.kind !== "move") W.base = { m, sd };
      else {
        const t = step.sign * W.turn, dx = m[0] - W.base.m[0], dy = m[1] - W.base.m[1];
        W.J[0][step.idx] = dx / t; W.J[1][step.idx] = dy / t;
        if (Math.hypot(dx, dy) < 2 * Math.max(...sd, ...W.base.sd) + 0.003) W.note = "That barely moved anything. Try a bigger test turn in Settings, or check the screw actually turned.";
      }
      W.i++;
      if (W.i >= W.steps.length) {
        D.cal[W.key] = { J: W.J, turn: W.turn, date: Date.now() };
        store.set(W.key === "sec" ? "calSec" : "calPriDay", D.cal[W.key]);
        D.wiz = null; D.hist = [];
        $("dayCalProgress").style.width = "0"; $("dayCalProgressText").textContent = "";
        $("dayCalInstruction").innerHTML = `<b>${W.key === "sec" ? "Secondary" : "Primary"} calibration saved.</b> The panels above now give ${W.key === "sec" ? "screw" : "bolt"}-by-${W.key === "sec" ? "screw" : "bolt"} instructions.`;
      }
    } catch (err) { W.note = err.message; }
    if (D.wiz) D.wiz.busy = false;
    renderDayWizard(); renderDay();
  };
  window.Day = { D, simTurn };
