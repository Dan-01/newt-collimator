  // ================================================================== EXTRAS
  const X = (S.x = {
    audio: { on: false, ctx: null, level: null, levelTag: "", levelT: 0, last: {}, lastT: {}, timer: null },
    nina: { mode: null, running: false, waiter: null },
    drift: store.get("drift", []),
    history: store.get("history", []),
    fieldBusy: false, coma: [], tilt: [], comaLogged: false,
    comaCal: store.get("calComa", null), tiltCal: store.get("calTilt", null),
    fieldCollector: null, wiz: {},
  });
  const tabActive = (name) => $("tab-" + name).classList.contains("active");

  // ------------------------------------------------------------------ generic step wizard
  function makeWizard(hostId) {
    const host = $(hostId);
    host.innerHTML = `<details class="stepfold" style="margin-top:10px;display:none"><summary></summary><ul class="steps"></ul></details><div class="stepcard" style="display:none"></div>
      <div class="progress" style="display:none"><div></div></div><div class="muted wz-pt" style="margin-top:6px"></div>
      <div class="row sticky-actions" style="display:none"><button class="primary big wz-act">Measure</button><button class="wz-cancel">Cancel</button></div>`;
    const q = (sel) => host.querySelector(sel);
    const el = { fold: q(".stepfold"), sum: q(".stepfold summary"), steps: q(".steps"), card: q(".stepcard"), prog: q(".progress"), bar: q(".progress>div"), pt: q(".wz-pt"), row: q(".row"), act: q(".wz-act"), cancel: q(".wz-cancel") };
    const W = {
      active: false, steps: [], i: 0, busy: false, note: "", ctx: {}, onDone: null, onCancel: null,
      start(steps, onDone, onCancel) { Object.assign(W, { active: true, steps, i: 0, busy: false, note: "", ctx: {}, onDone, onCancel }); render(); el.act.focus(); },
      progress(frac, text) { el.bar.style.width = 100 * frac + "%"; el.pt.textContent = text || ""; },
    };
    function render() {
      const on = W.active;
      el.row.style.display = el.prog.style.display = el.fold.style.display = on ? "" : "none";
      if (!on) { el.steps.innerHTML = ""; el.pt.textContent = ""; return; }
      el.card.style.display = "";
      el.sum.textContent = `Step ${W.i + 1} of ${W.steps.length} · ${W.steps[W.i].label}`;
      if (!W.busy) { el.bar.style.width = "0"; el.pt.textContent = "Waiting for you – then press Measure (or Space)."; }
      el.steps.innerHTML = W.steps.map((s, i) => `<li class="${i < W.i ? "done" : i === W.i ? "cur" : ""}">${i < W.i ? "✓" : i === W.i ? "▶" : "•"} ${s.label}</li>`).join("");
      el.card.innerHTML = W.steps[W.i].text + (W.note ? `<div class="warn" style="font-size:17px;margin-top:8px">${W.note}</div>` : "");
      el.act.disabled = W.busy;
      el.act.textContent = W.busy ? "Measuring…" : W.steps[W.i].button || "Measure";
    }
    el.act.onclick = async () => {
      if (!W.active || W.busy) return;
      const st = W.steps[W.i];
      W.busy = true; W.note = ""; render();
      try {
        await st.run(W.ctx, W);
        W.i++;
        if (W.i >= W.steps.length) {
          W.active = false; W.busy = false; W.progress(0, "");
          const html = W.onDone ? W.onDone(W.ctx) : "Done.";
          render(); el.card.style.display = ""; el.card.innerHTML = html;
          return;
        }
      } catch (err) { W.note = err.message; }
      W.busy = false; render();
    };
    el.cancel.onclick = () => { W.active = false; W.busy = false; S.collector = null; X.fieldCollector = null; W.progress(0, ""); el.card.style.display = "none"; if (W.onCancel) W.onCancel(); render(); };
    return W;
  }

  // standard "turn each screw, measure, turn back" calibration
  function screwSteps(names, noun, turn, measureFn, extra = "") {
    const t = Core.fmtTurn(turn).replace(" clockwise", "");
    const steps = [{ label: "Measure starting position", text: `Hold still and click <b>Measure</b>. ${extra}`, run: async (c, W) => { c.base = await measureFn(W); c.J = [names.map(() => NaN), names.map(() => NaN)]; } }];
    names.forEach((nm, i) => {
      steps.push({
        label: `${noun} ${nm}: turn and measure`, text: `Turn <b>${noun.toLowerCase()} ${nm}</b> by <b>${t} CLOCKWISE</b>, then click <b>Measure</b>.`,
        run: async (c, W) => {
          const r = await measureFn(W), dx = r.m[0] - c.base.m[0], dy = r.m[1] - c.base.m[1];
          c.J[0][i] = dx / turn; c.J[1][i] = dy / turn;
          if (Math.hypot(dx, dy) < 2 * Math.max(...r.sd, ...c.base.sd)) W.note = "That movement was close to the noise - consider a bigger test turn (Settings) or steadier conditions.";
        },
      });
      steps.push({ label: `${noun} ${nm}: turn back`, text: `Turn <b>${noun.toLowerCase()} ${nm}</b> back <b>${t} ANTICLOCKWISE</b>, then click <b>Measure</b>.`, run: async (c, W) => { c.base = await measureFn(W); } });
    });
    return steps;
  }

  // ------------------------------------------------------------------ camera rotation
  function currentRotation() {
    const h = S.last?.img?.hdr, r = h ? Core.headerInfo(h).rot : null;
    if (r != null) return r;
    const m = parseFloat(S.settings.camAngle);
    return isFinite(m) ? m : null;
  }
  function rotatedJ(cal) {
    const cur = currentRotation();
    if (cal.rot == null || cur == null) return { J: cal.J, note: "" };
    let d = ((cur - cal.rot) * (S.settings.rotSign || 1)) % 360;
    if (d > 180) d -= 360; if (d < -180) d += 360;
    if (Math.abs(d) < 0.5) return { J: cal.J, note: "" };
    return { J: Core.rotateJ(cal.J, d), note: `Calibration rotated ${d.toFixed(0)}° to match the camera's current angle.` };
  }

  // ------------------------------------------------------------------ audio
  function audioCtx() { if (!X.audio.ctx) X.audio.ctx = new (window.AudioContext || window.webkitAudioContext)(); return X.audio.ctx; }
  function speak(text) {
    if (!X.audio.on || !S.settings.voice || !window.speechSynthesis) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const v = speechSynthesis.getVoices().find((x) => /en[-_]GB/i.test(x.lang));
    if (v) u.voice = v;
    u.rate = 0.95;
    speechSynthesis.speak(u);
  }
  function announce(key, text) {
    const a = X.audio, now = Date.now(), since = now - (a.lastT[key] || 0);
    // repeat the same instruction every 30 s; a changed instruction waits 12 s so seeing jitter doesn't make it chatter
    if (a.last[key] === text ? since < 30000 : since < 12000 && !a.fresh) return;
    a.fresh = false;
    a.last[key] = text; a.lastT[key] = now;
    speak(text);
  }
  function setLevel(tag, f) { Object.assign(X.audio, { level: f, levelTag: tag, levelT: Date.now() }); }
  function beep(freq, dur) {
    try {
      const ctx = audioCtx(), o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = freq; o.type = "sine";
      g.gain.setValueAtTime(0.0001, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
      o.connect(g).connect(ctx.destination); o.start(); o.stop(ctx.currentTime + dur + 0.02);
    } catch { /* audio unavailable */ }
  }
  function beepLoop() {
    clearTimeout(X.audio.timer);
    const a = X.audio;
    if (!a.on) return;
    let next = 1000;
    if (S.settings.beeps && a.level != null && Date.now() - a.levelT < 10000) {
      const scale = a.levelTag === "coma" || a.levelTag === "tilt" ? 0.25 : 0.1;
      const r = Math.min(a.level / scale, 1);
      if (a.level < scale * 0.2) { beep(1320, 0.08); setTimeout(() => beep(1760, 0.1), 130); next = 1600; }
      else { beep(440 + (1 - r) * 700, 0.06); next = 180 + r * 1300; }
    }
    a.timer = setTimeout(beepLoop, next);
  }
  $("btnAudio").onclick = () => {
    X.audio.on = !X.audio.on;
    $("btnAudio").setAttribute("aria-pressed", X.audio.on);
    if (X.audio.on) { audioCtx().resume(); X.audio.last = {}; speak("Audio on. I'll read out each adjustment."); beepLoop(); }
    else if (window.speechSynthesis) speechSynthesis.cancel();
  };

  // ------------------------------------------------------------------ history log
  function logHistory(e) {
    const h = S.last?.img?.hdr ? Core.headerInfo(S.last.img.hdr) : {};
    X.history.push({ t: Date.now(), alt: h.alt ?? null, temp: h.temp ?? null, src: S.demo || S.day?.sim ? "demo" : S.replaying ? "replay" : "live", ...e });
    if (X.history.length > 3000) X.history.splice(0, X.history.length - 3000);
    store.set("history", X.history);
    if (tabActive("history")) renderHistory();
  }
  const fmtPct = (v) => (v == null || !isFinite(v) ? "" : (v * 100).toFixed(1) + " %");
  function histRow(e) {
    const val = { collimate: fmtPct(e.offset), coma: fmtPct(e.offset), lock: fmtPct(e.change), field: e.fwhm ? e.fwhm.toFixed(2) + " px" : "", day: fmtPct(e.sec), cal: "" }[e.type] ?? "";
    const label = { collimate: "Star collimation", coma: "Focused-field", lock: "Lock-screw check", field: "Field check", day: "Daytime check", cal: "Calibration" }[e.type] || e.type;
    const det = [];
    if (e.type === "field") { if (e.tilt != null) det.push(`tilt ${fmtPct(e.tilt)}`); if (e.coma != null) det.push(`coma centre ${fmtPct(e.coma)}`); if (e.name) det.push(e.name); }
    if (e.type === "day" && e.pri != null) det.push(`primary vs ref ${fmtPct(e.pri)}`);
    if (e.type === "lock") det.push(e.before != null ? `before ${fmtPct(e.before)} → after ${fmtPct(e.after)}` : "");
    if (e.type === "cal") det.push(e.what);
    if (e.alt != null) det.push(`alt ${e.alt.toFixed(0)}°`);
    if (e.temp != null) det.push(`${e.temp.toFixed(1)} °C`);
    return `<tr><td>${new Date(e.t).toLocaleString()}</td><td>${label}</td><td><b>${val}</b></td><td class="muted">${det.filter(Boolean).join(" · ")}</td></tr>`;
  }
  function renderHistory() {
    const f = $("histFilter").value, rows = X.history.filter((e) => !f || e.type === f).slice().reverse();
    $("histTable").innerHTML = rows.length ? `<table><tr><th>When</th><th>What</th><th>Result</th><th>Details</th></tr>${rows.slice(0, 400).map(histRow).join("")}</table>` : `<div class="muted">Nothing logged yet. Settled readings, checks and calibrations are recorded automatically.</div>`;
    const cv = $("histLogCanvas"), ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
    ctx.fillStyle = col("canvasbg"); ctx.fillRect(0, 0, W, H);
    const pts = X.history.filter((e) => ["collimate", "coma", "lock", "day"].includes(e.type));
    if (pts.length < 1) { ctx.fillStyle = col("muted"); ctx.font = "18px Segoe UI"; ctx.fillText("No readings yet", 20, 40); return; }
    const t0 = Math.min(...pts.map((e) => e.t)), t1 = Math.max(...pts.map((e) => e.t), t0 + 3600e3);
    const val = (e) => (e.type === "lock" ? e.after : e.type === "day" ? e.sec : e.offset) * 100;
    const ymax = Math.max(6, ...pts.map(val).filter(isFinite)) * 1.1;
    const X_ = (t) => 50 + ((t - t0) / (t1 - t0)) * (W - 70), Y_ = (v) => H - 30 - (v / ymax) * (H - 50);
    for (const [v, c] of [[2, col("good")], [5, col("warn")]]) { ctx.strokeStyle = c; ctx.setLineDash([6, 6]); ctx.beginPath(); ctx.moveTo(50, Y_(v)); ctx.lineTo(W - 20, Y_(v)); ctx.stroke(); }
    ctx.setLineDash([]); ctx.fillStyle = col("muted"); ctx.font = "14px Segoe UI";
    ctx.fillText(ymax.toFixed(0) + " %", 6, 20); ctx.fillText("0", 30, H - 30);
    ctx.fillText(new Date(t0).toLocaleDateString(), 50, H - 8); ctx.textAlign = "right"; ctx.fillText(new Date(t1).toLocaleDateString(), W - 20, H - 8); ctx.textAlign = "left";
    const colors = { collimate: col("accent"), coma: col("white"), lock: col("orange"), day: col("cyan") };
    for (const e of pts) { const v = val(e); if (!isFinite(v)) continue; ctx.fillStyle = colors[e.type]; ctx.beginPath(); ctx.arc(X_(e.t), Y_(v), 5, 0, 2 * Math.PI); ctx.fill(); }
    let lx = 60; ctx.font = "14px Segoe UI";
    for (const [k, lab] of [["collimate", "star"], ["coma", "focused field"], ["lock", "after locking"], ["day", "daytime secondary"]]) { ctx.fillStyle = colors[k]; ctx.fillRect(lx, 10, 12, 12); ctx.fillStyle = col("muted"); ctx.fillText(lab, lx + 18, 21); lx += ctx.measureText(lab).width + 50; }
  }
  function download(name, text, type) {
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  }
  $("histFilter").onchange = renderHistory;
  document.querySelector('nav button[data-tab="history"]').addEventListener("click", renderHistory);
  $("btnHistJson").onclick = () => download("collimation-history.json", JSON.stringify(X.history, null, 1), "application/json");
  $("btnHistCsv").onclick = () => {
    const cols = ["t", "type", "offset", "change", "before", "after", "sec", "pri", "fwhm", "tilt", "coma", "alt", "temp", "what", "name"];
    const lines = [["time", ...cols.slice(1)].join(",")].concat(X.history.map((e) => [new Date(e.t).toISOString(), ...cols.slice(1).map((c) => (e[c] == null ? "" : String(e[c]).replace(/,/g, ";")))].join(",")));
    download("collimation-history.csv", lines.join("\n"), "text/csv");
  };
  $("fileHist").onchange = async (e) => {
    try {
      const arr = JSON.parse(await e.target.files[0].text()); if (!Array.isArray(arr)) throw new Error("not a history file");
      const key = (x) => x.t + x.type, have = new Set(X.history.map(key));
      X.history = X.history.concat(arr.filter((x) => x.t && x.type && !have.has(key(x)))).sort((a, b) => a.t - b.t);
      store.set("history", X.history); renderHistory(); toast(`Imported ${arr.length} entries.`);
    } catch (err) { toast("Import failed: " + err.message); }
    e.target.value = "";
  };
  $("btnHistClear").onclick = async () => { if (await askConfirm("Delete all history entries? This can't be undone.", "Delete", true)) { X.history = []; store.set("history", []); renderHistory(); } };

  // ------------------------------------------------------------------ star collimation hooks: drift + logging
  function onDonut(res, img) {
    if (!res.ok || !img.hdr) return;
    const h = Core.headerInfo(img.hdr);
    if (h.alt == null && h.temp == null) return;
    X.drift.push({ t: Date.now(), alt: h.alt, temp: h.temp, nx: res.nx, ny: res.ny, pier: h.pier });
    if (X.drift.length > 4000) X.drift.splice(0, X.drift.length - 4000);
    if (X.drift.length % 10 === 0) store.set("drift", X.drift);
    clearTimeout(X.driftT); X.driftT = setTimeout(renderDrift, 500);
  }
  function afterCollimate(f, n, N) {
    if (n === 1) X.audio.fresh = true; // new averaging cycle: allow an immediate announcement
    setLevel("collimate", f);
    if (n >= N && !S.loggedCycle) { S.loggedCycle = true; logHistory({ type: "collimate", offset: f }); }
  }
  function dayAfter(fs, fp, n, N) {
    setLevel("day", fs);
    if (n >= N && !S.day.logged) { S.day.logged = true; logHistory({ type: "day", sec: fs, pri: fp }); }
  }
  function linfit(xs, ys) {
    const n = xs.length; if (n < 3) return null;
    const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
    let sxx = 0, sxy = 0; for (let i = 0; i < n; i++) { sxx += (xs[i] - mx) ** 2; sxy += (xs[i] - mx) * (ys[i] - my); }
    return sxx > 0 ? { slope: sxy / sxx, icpt: my - (sxy / sxx) * mx } : null;
  }
  function renderDrift() {
    store.set("drift", X.drift);
    const cv = $("driftCanvas"), ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
    ctx.fillStyle = col("canvasbg"); ctx.fillRect(0, 0, W, H);
    const d = X.drift, out = [];
    const panel = (key, x0, label, unit, minRange, per) => {
      const pts = d.filter((p) => p[key] != null), pw = W / 2 - 20;
      ctx.fillStyle = col("muted"); ctx.font = "14px Segoe UI"; ctx.fillText(label, x0 + 6, 18);
      if (pts.length < 3) { ctx.fillText("not enough data yet", x0 + 6, 40); return; }
      const xs = pts.map((p) => p[key]), lo = Math.min(...xs), hi = Math.max(...xs), span = Math.max(hi - lo, 1e-6);
      const ys = pts.flatMap((p) => [p.nx, p.ny]).map((v) => v * 100), ym = Math.max(5, ...ys.map(Math.abs)) * 1.1;
      const X_ = (v) => x0 + 30 + ((v - lo) / span) * (pw - 40), Y_ = (v) => H / 2 + 10 - (v / ym) * (H / 2 - 30);
      ctx.strokeStyle = col("line"); ctx.beginPath(); ctx.moveTo(x0 + 30, Y_(0)); ctx.lineTo(x0 + pw, Y_(0)); ctx.stroke();
      ctx.fillText(`${lo.toFixed(0)}${unit}`, x0 + 26, H - 6); ctx.textAlign = "right"; ctx.fillText(`${hi.toFixed(0)}${unit}`, x0 + pw, H - 6); ctx.textAlign = "left";
      for (const p of pts) { ctx.fillStyle = col("cyan"); ctx.fillRect(X_(p[key]) - 2, Y_(p.nx * 100) - 2, 4, 4); ctx.fillStyle = col("orange"); ctx.fillRect(X_(p[key]) - 2, Y_(p.ny * 100) - 2, 4, 4); }
      if (hi - lo < minRange) { ctx.fillStyle = col("muted"); ctx.fillText(`need ≥ ${minRange}${unit} range for a trend`, x0 + 6, 38); return; }
      const fx = linfit(xs, pts.map((p) => p.nx)), fy = linfit(xs, pts.map((p) => p.ny));
      if (!fx || !fy) return;
      for (const [f, c] of [[fx, col("cyan")], [fy, col("orange")]]) { ctx.strokeStyle = c; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(X_(lo), Y_((f.icpt + f.slope * lo) * 100)); ctx.lineTo(X_(hi), Y_((f.icpt + f.slope * hi) * 100)); ctx.stroke(); }
      out.push({ key, shift: Math.hypot(fx.slope, fy.slope) * per });
    };
    panel("alt", 0, "Shadow offset vs altitude (cyan x, orange y)", "°", 10, 30);
    panel("temp", W / 2, "vs temperature", "°C", 2, 5);
    const msgs = [];
    for (const o of out) {
      if (o.key === "alt") msgs.push(o.shift > 0.03 ? `<span class="warn">Collimation shifts about ${(o.shift * 100).toFixed(1)} % per 30° of altitude.</span> The primary is probably moving in its cell: check the mirror clips and lateral supports, and collimate near your usual imaging altitude.` : `Stable with altitude (${(o.shift * 100).toFixed(1)} % per 30°).`);
      if (o.key === "temp") msgs.push(o.shift > 0.02 ? `<span class="warn">Collimation changes about ${(o.shift * 100).toFixed(1)} % per 5 °C.</span> Let the scope cool fully, fan on, before collimating.` : `Stable with temperature (${(o.shift * 100).toFixed(1)} % per 5 °C).`);
    }
    $("sumDrift").textContent = d.length < 3 ? "needs frames from several altitudes" : `${d.length} frames` + (out.find((o) => o.key === "alt") ? ` · ${(out.find((o) => o.key === "alt").shift * 100).toFixed(1)} % per 30° altitude` : "");
    $("driftCanvas").style.display = d.length < 3 ? "none" : "";
    $("driftSummary").innerHTML = (msgs.length ? msgs.join("<br>") : "Collecting data. Collimate at a few different altitudes to see whether the primary shifts.") + `<br><span class="muted">${d.length} frames logged.</span>`;
  }
  $("btnDriftClear").onclick = async () => { if (await askConfirm("Clear the drift data?", "Clear", true)) { X.drift = []; store.set("drift", []); renderDrift(); } };

  // ------------------------------------------------------------------ lock-screw check
  $("btnLockStart").onclick = () => {
    if (!haveSource()) { toast("Connect NINA (folder or API) on the Setup tab, or start Demo mode, first."); return; }
    const W = X.wiz.lock;
    const m = () => measure((f, t) => W.progress(f, t));
    W.start([
      { label: "Measure before locking", text: "Leave the locking screws loose for now and click <b>Measure</b>.", run: async (c) => { c.before = await m(); } },
      { label: "Tighten locks and measure", text: "Now <b>gently tighten the locking screws</b>, a little at a time and evenly. Recentre the star if needed, then click <b>Measure</b>.", run: async (c) => { c.after = await m(); } },
    ], (c) => {
      const b = c.before.m, a = c.after.m, ch = Math.hypot(a[0] - b[0], a[1] - b[1]), fa = Math.hypot(...a), fb = Math.hypot(...b);
      logHistory({ type: "lock", change: ch, before: fb, after: fa });
      $("sumLock").textContent = `last run ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}: shift ${fmtPct(ch)}`;
      S.hist = []; S.loggedCycle = false;
      const noise = 2.5 * Math.hypot(Math.max(...c.before.se), Math.max(...c.after.se));
      if (ch < Math.max(0.008, noise)) return `<b class="l3">Locks didn't move anything</b> (change ${fmtPct(ch)}). You're done.`;
      return `<b class="l1">Tightening the locks shifted collimation by ${fmtPct(ch)}</b> (now ${fmtPct(fa)}).` +
        (fa >= 0.02 ? " Back the locks off slightly, apply the suggested correction, and try locking again a bit more gently. Tightening them unevenly is the usual cause." : " Still within the excellent range, so you can leave it.");
    });
  };

  // ------------------------------------------------------------------ focused field: live coma + tilt
  function fieldFrame(img, name) {
    if (X.fieldBusy) return null;
    X.fieldBusy = true;
    runField(img, name).finally(() => { X.fieldBusy = false; });
    return null;
  }
  $("btnFieldLive").onclick = () => {
    S.fieldLive = !S.fieldLive;
    $("btnFieldLive").textContent = S.fieldLive ? "Live: on – click to stop" : "Live: analyse every new frame";
    $("btnFieldLive").setAttribute("aria-pressed", S.fieldLive);
    X.fieldT = 0;
    X.coma = []; X.tilt = []; X.comaLogged = false;
    toast(S.fieldLive ? "Live focused-field mode: new frames now go to the Field check tab (not the donut view)." : "Live focused-field mode off: frames go to the Collimate tab again.", 6000);
    updateNinaLabel();
  };
  const fieldN = () => Math.max(3, Math.round(S.settings.average / 2));
  function onFieldReport(rep, img, name) {
    const c = rep.coma, t = rep.tiltPlane, live = S.fieldLive;
    if (c && c.usable) { X.coma.push([c.px, c.py]); while (X.coma.length > fieldN()) X.coma.shift(); X.comaT = Date.now(); }
    X.fieldT = Date.now(); X.lastFieldOk = !!(c && c.usable);
    if (t) { X.tilt.push([t.tx, t.ty]); while (X.tilt.length > fieldN()) X.tilt.shift(); X.tiltT = Date.now(); }
    if (X.fieldCollector) feedFieldCollector(rep);
    if (!live) logHistory({ type: "field", fwhm: rep.centre, tilt: t ? t.mag : null, coma: c && c.usable ? c.offsetFrac : null, name });
    renderComa(rep); renderTilt();
  }
  function renderComa(rep) {
    const c = rep?.coma, n = X.coma.length;
    renderCalStatus();
    if (!n) {
      $("comaNum").innerHTML = "–<small> %</small>"; $("comaNum").className = "bignum";
      $("comaVerdict").textContent = c && !c.usable ? "No measurable coma pattern in this frame" : "";
      $("comaVerdict").className = "verdict muted";
      if (c && !c.usable) $("comaAdvice").innerHTML = "Stars show no consistent coma pattern. Either collimation and spacing are already very good, or there are too few stars. Try a longer exposure or a richer field.";
      return;
    }
    const m = mean(X.coma), f = Math.hypot(...m), N = fieldN();
    const v = f < 0.05 ? { text: "Excellent", level: 3 } : f < 0.1 ? { text: "Good", level: 2 } : f < 0.2 ? { text: "Small tweak", level: 1 } : { text: "Needs adjustment", level: 0 };
    $("comaNum").innerHTML = `${(f * 100).toFixed(1)}<small> % of half-diagonal</small>`; $("comaNum").className = "bignum l" + v.level;
    $("comaVerdict").textContent = v.text + (n < N ? ` (settling ${n}/${N})` : ""); $("comaVerdict").className = "verdict l" + v.level;
    setLevel("coma", f);
    if (n >= N && !X.comaLogged) { X.comaLogged = true; logHistory({ type: "coma", offset: f }); }
    const dir = `${m[1] < -0.03 ? "above" : m[1] > 0.03 ? "below" : ""} ${m[0] < -0.03 ? "left of" : m[0] > 0.03 ? "right of" : ""}`.trim() || "at";
    if (f < 0.05) { $("comaAdvice").innerHTML = "<b>Coma is centred.</b> Collimation is as good as this method can tell. Run the lock-screw check."; if (n >= N) announce("coma", "Coma is centred. Excellent."); return; }
    if (!X.comaCal || !X.comaCal.J.flat().every(isFinite)) { $("comaAdvice").innerHTML = `The coma pattern is centred ${dir} the frame centre (white ring). Run <b>Calibrate bolts on the focused field</b> to get bolt instructions.`; return; }
    const rj = rotatedJ(X.comaCal), p = Core.prescribe(rj.J, m, { gain: S.settings.gain, names: BOLTS });
    const combo = p.combo.filter((x) => x.turns).map((x) => `Bolt ${x.name}: ${Core.fmtTurn(x.turns)}`);
    $("comaAdvice").innerHTML = `<b>Turn bolt ${p.single.name} ${Core.fmtTurn(p.single.turns)}</b>` + (combo.length > 1 ? `<div class="muted" style="font-size:16px;margin-top:6px">Or: ${combo.join(" · ")}</div>` : "") +
      `<div class="muted" style="font-size:15px;margin-top:6px">Refocus if needed, then press "Reset average". ${rj.note}</div>`;
    if (n >= N) announce("coma", `Bolt ${p.single.name}, ${Core.spokenTurn(p.single.turns)}.`);
  }
  function renderTilt() {
    const n = X.tilt.length;
    if (!n) { $("tiltNum").innerHTML = "–<small> %</small>"; return; }
    const m = mean(X.tilt), f = Math.hypot(...m);
    const v = f < 0.05 ? { text: "No significant tilt", level: 3 } : f < 0.1 ? { text: "Slight tilt", level: 2 } : f < 0.2 ? { text: "Noticeable tilt", level: 1 } : { text: "Strong tilt", level: 0 };
    $("tiltNum").innerHTML = `${(f * 100).toFixed(1)}<small> % softer</small>`; $("tiltNum").className = "bignum l" + v.level;
    const side = `${m[1] < -0.02 ? "top" : m[1] > 0.02 ? "bottom" : ""}${Math.abs(m[1]) > 0.02 && Math.abs(m[0]) > 0.02 ? "-" : ""}${m[0] < -0.02 ? "left" : m[0] > 0.02 ? "right" : ""}`;
    $("tiltVerdict").textContent = v.text + (side && f >= 0.05 ? ` – stars softer towards the ${side}` : ""); $("tiltVerdict").className = "verdict l" + v.level;
    if (f < 0.05) { $("tiltAdvice").innerHTML = "<b>Sensor is square.</b> Nothing to do."; return; }
    if (!X.tiltCal || !X.tiltCal.J.flat().every(isFinite)) { $("tiltAdvice").innerHTML = "Stars soften towards the " + (side || "edge") + ". Calibrate your tilt-plate screws for instructions (focus first)."; return; }
    const names = X.tiltCal.names, p = Core.prescribe(X.tiltCal.J, m, { gain: S.settings.gain, names, maxTurn: 0.5 });
    const moves = p.combo.filter((x) => x.turns).map((x) => `Screw ${x.name}: ${Core.fmtTurn(x.turns)}`);
    $("tiltAdvice").innerHTML = moves.length ? moves.join("<br>") + `<div class="muted" style="font-size:15px;margin-top:6px">Push-pull plates: loosen the partner screw first, then retighten. Refocus afterwards.</div>` : "Within one step of square.";
  }
  function renderCalStatus() {
    const ok = (c) => c && c.J.flat().every(isFinite);
    $("comaCalStatus").textContent = ok(X.comaCal) ? `Bolts calibrated on the focused field ${new Date(X.comaCal.date).toLocaleDateString()}.` : "Not calibrated yet.";
    $("tiltCalStatus").textContent = ok(X.tiltCal) ? `Tilt plate (${X.tiltCal.names.length} screws) calibrated ${new Date(X.tiltCal.date).toLocaleDateString()}.` : "Not calibrated yet.";
  }
  $("btnComaReset").onclick = () => { X.coma = []; X.tilt = []; X.comaLogged = false; renderComa(null); renderTilt(); };

  function feedFieldCollector(rep) {
    const c = X.fieldCollector; c.tries++;
    const v = c.key === "coma" ? (rep.coma && rep.coma.usable ? [rep.coma.px, rep.coma.py] : null) : rep.tiltPlane ? [rep.tiltPlane.tx, rep.tiltPlane.ty] : null;
    if (v) c.vals.push(v);
    c.onProgress(c.vals.length / c.need, `Measuring: ${c.vals.length}/${c.need} good frames` + (v ? "" : " · last frame unusable"));
    if (c.vals.length >= c.need || c.tries >= c.need * 3) {
      X.fieldCollector = null;
      if (c.vals.length < 2) c.reject(new Error(c.key === "coma" ? "No measurable coma pattern - make the test turn bigger or use a richer star field." : "Too few stars to measure tilt."));
      else { const m = mean(c.vals); c.resolve({ m, sd: std(c.vals, m) }); }
    }
  }
  const fieldMeasure = (key, W) => new Promise((resolve, reject) => {
    if (!S.fieldLive) { reject(new Error("Turn on Live mode first, so each new focused frame is analysed.")); return; }
    X.fieldCollector = { key, need: 3, vals: [], tries: 0, resolve, reject, onProgress: (f, t) => W.progress(f, t) };
  });
  $("btnComaCal").onclick = () => {
    if (!S.fieldLive) { toast("Turn on Live mode first (and keep NINA taking focused frames)."); return; }
    const turn = S.settings.turn;
    X.wiz.coma.start(screwSteps(BOLTS, "Bolt", turn, (W) => fieldMeasure("coma", W), "Each measurement uses 3 focused frames."), (c) => {
      X.comaCal = { J: c.J, turn, date: Date.now(), rot: currentRotation() };
      store.set("calComa", X.comaCal); X.coma = []; renderComa(null);
      logHistory({ type: "cal", what: "Primary bolts (focused field)" });
      return "<b>Saved.</b> The coma panel now gives bolt instructions.";
    });
  };
  $("btnTiltCal").onclick = () => {
    if (!S.fieldLive) { toast("Turn on Live mode first (and keep NINA taking focused frames)."); return; }
    const k = Number(S.settings.tiltScrews) || 3, names = Array.from({ length: k }, (_, i) => String(i + 1)), turn = S.settings.turn;
    X.wiz.tilt.start(screwSteps(names, "Screw", turn, (W) => fieldMeasure("tilt", W), "Number the tilt-plate screws 1, 2, 3… clockwise looking at the back of the camera, starting from the top."), (c) => {
      X.tiltCal = { J: c.J, names, turn, date: Date.now() };
      store.set("calTilt", X.tiltCal); X.tilt = []; renderTilt(); renderCalStatus();
      logHistory({ type: "cal", what: `Tilt plate (${k} screws)` });
      return "<b>Saved.</b> The tilt panel now gives screw instructions.";
    });
  };

  // ------------------------------------------------------------------ NINA Advanced API
  function ninaURL(path, params = {}) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== "" && v != null) q.set(k, v);
    const qs = q.toString();
    return `http://${S.settings.ninaHost || "localhost"}:${S.settings.ninaPort || 1888}/v2/api${path}${qs ? "?" + qs : ""}`;
  }
  const ninaStatus = (html) => ($("ninaStatus").innerHTML = html);
  function updateNinaLabel() { $("ninaExpLabel").textContent = `${S.fieldLive ? "focused-field" : "donut"} exposure: ${S.fieldLive ? S.settings.fieldExp : S.settings.donutExp} s`; }
  async function ninaTest() {
    ninaStatus("Testing connection…");
    try {
      const r = await fetch(ninaURL("/version"), { cache: "no-store" });
      const j = await r.json();
      X.nina.mode = "cors";
      ninaStatus(`<span class="l3">Connected</span> – Advanced API ${j.Response ?? ""}.`);
      return true;
    } catch {
      try {
        await fetch(ninaURL("/version"), { mode: "no-cors", cache: "no-store" });
        X.nina.mode = "blind";
        ninaStatus(`<span class="l2">NINA answered</span>, but the browser can't read its replies (cross-origin rules). Exposures can still be triggered; the app waits for each frame to appear in the folder.`);
        return true;
      } catch {
        X.nina.mode = null;
        ninaStatus(`<span class="warn">Can't reach NINA at ${S.settings.ninaHost}:${S.settings.ninaPort}.</span> Is NINA running with the Advanced API plugin installed and its API enabled?`);
        return false;
      }
    }
  }
  async function ninaCapture(dur) {
    const url = ninaURL("/equipment/camera/capture", { duration: dur, gain: S.settings.gainNina, save: true, omitImage: true, waitForResult: X.nina.mode === "cors" ? true : "" });
    if (X.nina.mode === "cors") {
      const j = await (await fetch(url, { cache: "no-store" })).json();
      if (!j.Success) throw new Error(j.Error || "NINA refused the capture");
    } else await fetch(url, { mode: "no-cors", cache: "no-store" });
  }
  function frameArrived() { const w = X.nina.waiter; if (w) { X.nina.waiter = null; w(); } }
  const waitFrame = (ms) => new Promise((res, rej) => {
    const t = setTimeout(() => { X.nina.waiter = null; rej(new Error(X.api.on ? "No new frame arrived from NINA's image history." : "No new frame arrived in the connected folder. Check NINA saves images there.")); }, ms);
    X.nina.waiter = () => { clearTimeout(t); res(); };
  });
  async function ninaLoop() {
    if (X.nina.running) { X.nina.running = false; $("btnNinaLoop").textContent = "Stopping…"; return; }
    if (!S.dir && !X.api.on) { toast("Connect the NINA image folder or the NINA API first – that's how the frames arrive."); return; }
    if (!X.nina.mode && !(await ninaTest())) return;
    X.nina.running = true; $("btnNinaLoop").textContent = "Stop exposures";
    let n = 0;
    while (X.nina.running) {
      const dur = S.fieldLive ? S.settings.fieldExp : S.settings.donutExp;
      try {
        ninaStatus(`Exposing ${dur} s… (#${++n})`);
        const wait = waitFrame(dur * 1000 + 45000);
        await ninaCapture(dur);
        await wait;
      } catch (err) { ninaStatus(`<span class="warn">Stopped:</span> ${err.message}`); break; }
      await new Promise((r) => setTimeout(r, 250));
    }
    X.nina.running = false; $("btnNinaLoop").textContent = "Start exposures";
    if (n && !/Stopped/.test($("ninaStatus").textContent)) ninaStatus(`Stopped after ${n} exposures.`);
  }
  // ------------------------------------------------------------------ frames straight from NINA (no folder; any browser)
  X.api = { on: false, timer: null, count: null, newestFirst: null, busy: false, fails: 0 };
  async function apiJSON(path, params) {
    const j = await (await fetch(ninaURL(path, params), { cache: "no-store" })).json();
    if (j.Success === false) throw new Error(j.Error || "NINA returned an error");
    return j.Response;
  }
  async function apiCount() {
    const r = await apiJSON("/image-history", { count: true });
    const n = typeof r === "number" ? r : Array.isArray(r) ? r.length : Number(r);
    if (!isFinite(n)) throw new Error("Unexpected image-history reply");
    return n;
  }
  const entryTime = (e) => {
    if (!e || typeof e !== "object") return NaN;
    for (const k of Object.keys(e)) if (/date|time/i.test(k)) { const t = Date.parse(e[k]); if (isFinite(t)) return t; }
    return NaN;
  };
  async function apiLatestIndex(n) {
    // Work out once whether NINA's history is oldest-first (usual) or newest-first.
    if (X.api.newestFirst == null && n >= 2) {
      try {
        const first = await apiJSON("/image-history", { index: 0 }), last = await apiJSON("/image-history", { index: n - 1 });
        const t0 = entryTime(Array.isArray(first) ? first[0] : first), t1 = entryTime(Array.isArray(last) ? last[0] : last);
        if (isFinite(t0) && isFinite(t1)) X.api.newestFirst = t0 > t1;
      } catch { /* fall back to oldest-first */ }
    }
    return X.api.newestFirst ? 0 : n - 1;
  }
  async function apiFetchImage(idx) {
    const r = await fetch(ninaURL(`/image/${idx}`, { raw_fits: true }), { cache: "no-store" });
    const ct = r.headers.get("content-type") || "";
    let buf;
    if (ct.includes("json")) {
      const j = await r.json();
      if (j.Success === false) throw new Error(j.Error || "NINA couldn't send the image");
      if (typeof j.Response !== "string") throw new Error("Unexpected image reply");
      const bin = atob(j.Response), u = new Uint8Array(bin.length);
      for (let i = 0; i < u.length; i++) u[i] = bin.charCodeAt(i);
      buf = u.buffer;
    } else buf = await r.arrayBuffer();
    return Core.parseFITS(buf);
  }
  function apiStop(quiet) {
    if (!X.api.on) return;
    clearInterval(X.api.timer); X.api.on = false;
    $("btnConnectApi").textContent = "NINA API"; $("btnConnectApi").setAttribute("aria-pressed", "false"); $("btnConnectApi").classList.remove("primary");
    if (!quiet) setStatus("Not connected", "");
  }
  async function apiStart() {
    if (X.api.on) { apiStop(); return; }
    if (S.demo) stopDemo();
    if (!(await ninaTest())) return;
    if (X.nina.mode !== "cors") {
      ninaStatus(`<span class="warn">NINA answered, but this browser isn't allowed to read its replies.</span> In NINA, open the Advanced API plugin's settings and enable its cross-origin / access-control header option if it has one, then try again. Otherwise use Edge or Chrome with <b>Connect NINA folder</b>.`);
      toast("NINA's API isn't letting the browser read images – see the NINA control panel for what to change.", 8000);
      return;
    }
    try { X.api.count = await apiCount(); } catch (err) { toast("Couldn't read NINA's image history: " + err.message); return; }
    clearInterval(S.pollTimer); S.dir = null;
    S.hist = []; S.series = []; S.frames = 0; S.last = null;
    X.api.on = true; X.api.fails = 0; X.api.newestFirst = null;
    $("btnConnectApi").textContent = "Disconnect API"; $("btnConnectApi").setAttribute("aria-pressed", "true"); $("btnConnectApi").classList.add("primary");
    setStatus(`NINA API (${S.settings.ninaHost}) · waiting for the next frame`, "live");
    goToNextStep();
    X.api.timer = setInterval(apiPoll, Math.max(500, S.settings.poll));
  }
  async function apiPoll() {
    if (!X.api.on || X.api.busy || S.replaying) return;
    X.api.busy = true;
    try {
      const n = await apiCount();
      if (n < X.api.count) X.api.count = n; // history was cleared in NINA
      if (n > X.api.count) {
        const idx = await apiLatestIndex(n), img = await apiFetchImage(idx);
        X.api.count = n;
        handleFrame(img, `NINA image #${n}`);
        setStatus(`NINA API (${S.settings.ninaHost}) · last: image #${n}`, "live");
      }
      X.api.fails = 0;
    } catch (err) {
      if (++X.api.fails >= 5) { apiStop(true); setStatus("Lost contact with NINA – click NINA API to reconnect (" + err.message + ")", "bad"); announce("conn", "Lost contact with NINA."); }
    } finally { X.api.busy = false; }
  }
  $("btnConnectApi").onclick = apiStart;

  $("btnNinaTest").onclick = ninaTest;
  $("btnNinaLoop").onclick = ninaLoop;

  // ------------------------------------------------------------------ replay saved frames (any browser)
  X.replay = { files: [], i: 0, timer: null, paused: false };
  function replayStart(fileList) {
    const files = [...fileList].filter((f) => /\.(fits?|fts)$/i.test(f.name))
      .sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name, undefined, { numeric: true }));
    if (!files.length) { toast("No FITS files found in that selection."); return; }
    replayStop(true);
    if (S.demo) stopDemo();
    Object.assign(X.replay, { files, i: 0, paused: false });
    S.replaying = true; S.hist = []; S.series = []; S.frames = 0; S.loggedCycle = false;
    $("replayBar").style.display = "inline-flex"; $("btnReplayPause").textContent = "Pause";
    setStatus(`Replaying ${files.length} saved frames`, "demo");
    replayStep();
  }
  async function replayStep() {
    const R = X.replay;
    if (!S.replaying || R.paused) return;
    if (R.i >= R.files.length) { $("replayText").textContent = `Finished: ${R.files.length} frames`; S.replaying = false; setStatus("Replay finished", ""); return; }
    const f = R.files[R.i++];
    try { handleFrame(Core.parseFITS(await f.arrayBuffer()), f.name); } catch (err) { toast(`Skipped ${f.name}: ${err.message}`); }
    $("replayText").textContent = `Frame ${R.i}/${R.files.length}`;
    R.timer = setTimeout(replayStep, Number($("replaySpeed").value) + (S.fieldLive ? 300 : 0));
  }
  function replayStop(quiet) {
    clearTimeout(X.replay.timer); S.replaying = false; X.replay.paused = false;
    $("replayBar").style.display = "none";
    if (!quiet) setStatus(S.dir ? `Watching ${S.dir.name}` : X.api.on ? "NINA API connected" : "Not connected", S.dir || X.api.on ? "live" : "");
  }
  $("fileReplay").onchange = (e) => { replayStart(e.target.files); e.target.value = ""; };
  $("dirReplay").onchange = (e) => { replayStart(e.target.files); e.target.value = ""; };
  $("btnReplayStop").onclick = () => replayStop();
  $("btnReplayPause").onclick = () => {
    const R = X.replay; R.paused = !R.paused;
    $("btnReplayPause").textContent = R.paused ? "Resume" : "Pause";
    if (!R.paused) replayStep();
  };

  // ------------------------------------------------------------------ init
  function initExtras() {
    X.wiz.lock = makeWizard("lockWiz");
    X.wiz.coma = makeWizard("comaWiz");
    X.wiz.tilt = makeWizard("tiltWiz");
    renderCalStatus(); renderDrift(); updateNinaLabel();
    $("btnSetSave").addEventListener("click", updateNinaLabel);
    if (location.protocol.startsWith("http")) {
      const l = document.createElement("link"); l.rel = "manifest"; l.href = "manifest.webmanifest"; document.head.appendChild(l);
      if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
    }
  }
