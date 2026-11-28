  // ================================================================== MOUNT RECENTRING
  /* Keeps the (defocused) star centred by nudging the mount through NINA's Advanced API
     websocket "Move mount axis" channel - no plate solving, so it works on a donut.

     Documented API (Advanced API websockets, PUBLISH /mount on ws://<host>:<port>/v2):
       message {"direction": "east"|"west"|"north"|"south", "rate": <number>}
       the command must be resent about every second; the server stops the axis by itself
       if no command arrives for two seconds.
     The rate's units are not documented, so the app never assumes them: it calibrates the
     pixel response of a fixed-length pulse per unit of rate, and scales the rate to move
     a given number of pixels. */
  const MOUNT_DEFAULTS = { mountRate: 0.02, mountMaxRate: 0.1, mountPulseMs: 1000, mountSettleMs: 2500, mountFrames: 2 };
  for (const [k, v] of Object.entries(MOUNT_DEFAULTS)) if (S.settings[k] == null) S.settings[k] = v;
  const M = (S.mount = {
    cal: store.get("calMount", null), busy: false, abort: false, auto: false, autoTimer: null, lastAuto: 0, ws: null,
  });
  const mountReady = () => !!(M.cal && M.cal.J && M.cal.J.flat().every(isFinite));
  const mStatus = (html) => { const el = $("mountStatus"); if (el) el.innerHTML = html; };
  // sleep() is shared with focuser.js (same scope)

  function mountWsURL() { return `ws://${S.settings.ninaHost || "localhost"}:${S.settings.ninaPort || 1888}/v2/mount`; }
  function mountSocket() {
    if (M.ws && M.ws.readyState === WebSocket.OPEN) return Promise.resolve(M.ws);
    return new Promise((resolve, reject) => {
      let ws;
      try { ws = new WebSocket(mountWsURL()); } catch (err) { reject(err); return; }
      const t = setTimeout(() => { try { ws.close(); } catch { /* ignore */ } reject(new Error("NINA's websocket didn't answer. Is the Advanced API plugin running?")); }, 4000);
      ws.onopen = () => { clearTimeout(t); M.ws = ws; resolve(ws); };
      ws.onerror = () => { clearTimeout(t); reject(new Error(`Couldn't open ${mountWsURL()} – is the Advanced API plugin running with its websockets enabled?`)); };
      ws.onclose = () => { if (M.ws === ws) M.ws = null; };
    });
  }

  /* One nudge on one axis. amount > 0 = east (RA) / north (Dec), < 0 = west / south.
     The pulse has a fixed timing pattern; only the rate changes, so the motion is
     proportional to |amount| whatever the server's overrun after the last command. */
  async function pulse(axis, amount) {
    if (!amount) return;
    const rate = Math.min(Math.abs(amount), S.settings.mountMaxRate);
    const direction = axis === "ra" ? (amount > 0 ? "east" : "west") : amount > 0 ? "north" : "south";
    const ws = await mountSocket();
    const msg = JSON.stringify({ direction, rate });
    const end = Date.now() + S.settings.mountPulseMs;
    while (Date.now() < end) {
      if (M.abort) break;
      ws.send(msg);
      await sleep(Math.min(400, Math.max(50, end - Date.now())));
    }
    // ASCOM MoveAxis treats rate 0 as "stop"; harmless if the plugin ignores it, since
    // the server also stops on its own once commands stop arriving.
    try { ws.send(JSON.stringify({ direction, rate: 0 })); } catch { /* socket gone */ }
  }

  // wait until `n` new frames have arrived, then return the star centre from the latest one
  async function freshStar(n = S.settings.mountFrames, timeoutMs = 120000) {
    const start = S.frames, t0 = Date.now();
    while (S.frames < start + n) {
      if (M.abort) throw new Error("Stopped.");
      if (Date.now() - t0 > timeoutMs) throw new Error("No new frames arrived – keep NINA taking exposures (or press Start exposures).");
      await sleep(150);
    }
    const o = S.last?.res?.outer;
    if (!o) throw new Error("Lost the star – it may have left the frame. Recentre by hand, then try again.");
    return [o.cx, o.cy];
  }
  async function settleAndMeasure(k = 2) {
    await sleep(S.settings.mountSettleMs);
    const pts = [];
    for (let i = 0; i < k; i++) pts.push(await freshStar(i === 0 ? S.settings.mountFrames : 1));
    return mean(pts);
  }

  function currentPier() {
    const h = S.last?.img?.hdr;
    return h ? Core.headerInfo(h).pier : null;
  }
  // calibration adjusted for camera rotation (shared helper) and meridian flips
  function mountJ() {
    const r = rotatedJ(M.cal), pier = currentPier();
    if (M.cal.pier && pier && pier !== M.cal.pier) return { J: r.J.map((row) => row.map((v) => -v)), note: (r.note + " Flipped for the other side of the pier.").trim() };
    return r;
  }

  async function calibrateMount() {
    if (M.busy) return;
    if (!S.last?.res?.outer) { toast("Need a star in view first – start exposures and centre a star."); return; }
    if (!await askConfirm("The app will nudge the mount a little east/west and north/south and watch the star move.\n\nMake sure nothing can snag (cables, dew heater straps).", "Start")) return;
    M.busy = true; M.abort = false; setMountButtons();
    const rate = S.settings.mountRate, J = [[NaN, NaN], [NaN, NaN]];
    try {
      await mountSocket();
      mStatus("Measuring starting position…");
      let base = await settleAndMeasure();
      for (const [col, axis, label] of [[0, "ra", "east"], [1, "dec", "north"]]) {
        mStatus(`Nudging ${label}…`);
        await pulse(axis, rate);
        const moved = await settleAndMeasure();
        J[0][col] = (moved[0] - base[0]) / rate; J[1][col] = (moved[1] - base[1]) / rate;
        const px = Math.hypot(moved[0] - base[0], moved[1] - base[1]);
        if (px < 3) throw new Error(`The star barely moved (${px.toFixed(1)} px) for a ${label} nudge. Increase "Nudge rate" in Settings and calibrate again.`);
        if (px > 0.3 * Math.hypot(S.last.img.w, S.last.img.h)) throw new Error(`The star moved ${px.toFixed(0)} px for one nudge – far too much. Reduce "Nudge rate" in Settings.`);
        mStatus(`Nudging back ${label === "east" ? "west" : "south"}…`);
        await pulse(axis, -rate);
        base = await settleAndMeasure();
      }
      const det = J[0][0] * J[1][1] - J[0][1] * J[1][0];
      if (Math.abs(det) < 1e-9 * Math.hypot(...J.flat()) ** 2) throw new Error("RA and Dec nudges moved the star in the same direction – calibration unusable. Try again.");
      M.cal = { J, rate, date: Date.now(), rot: currentRotation(), pier: currentPier() };
      store.set("calMount", M.cal);
      logHistory({ type: "cal", what: "Mount nudges" });
      const pxPer = (c) => Math.hypot(J[0][c], J[1][c]) * rate;
      mStatus(`<span class="l3">Mount calibrated.</span> One nudge moves the star ${pxPer(0).toFixed(0)} px (RA) / ${pxPer(1).toFixed(0)} px (Dec).`);
    } catch (err) { mStatus(`<span class="warn">Calibration stopped:</span> ${err.message}`); }
    M.busy = false; M.abort = false; setMountButtons();
  }

  const offCentre = () => {
    const o = S.last?.res?.outer, im = S.last?.img;
    if (!o || !im) return null;
    const d = [im.w / 2 - o.cx, im.h / 2 - o.cy];
    return { d, frac: Math.hypot(d[0] / im.w, d[1] / im.h) };
  };

  async function recentre(auto = false) {
    if (M.busy) return false;
    if (!mountReady()) { if (!auto) toast("Calibrate the mount nudges first."); return false; }
    const first = offCentre();
    if (!first) { if (!auto) toast("No star in view."); return false; }
    M.busy = true; M.abort = false; setMountButtons();
    let ok = false;
    try {
      await mountSocket();
      for (let it = 1; it <= 3; it++) {
        const oc = offCentre();
        if (!oc) throw new Error("Lost the star.");
        if (oc.frac < 0.02) { ok = true; break; }
        const { J } = mountJ(), det = J[0][0] * J[1][1] - J[0][1] * J[1][0];
        // amounts (in rate units) that move the star by d: J u = d
        let u = [(J[1][1] * oc.d[0] - J[0][1] * oc.d[1]) / det, (-J[1][0] * oc.d[0] + J[0][0] * oc.d[1]) / det];
        // safety: never ask for more than a quarter of the frame diagonal in one step
        const im = S.last.img, maxPx = 0.25 * Math.hypot(im.w, im.h), px = Math.hypot(oc.d[0], oc.d[1]);
        if (px > maxPx) u = u.map((v) => (v * maxPx) / px);
        mStatus(`${auto ? "Auto-recentring" : "Recentring"} (step ${it}/3): star is ${Math.round(px)} px off centre…`);
        await pulse("ra", u[0]);
        await pulse("dec", u[1]);
        await sleep(S.settings.mountSettleMs);
        await freshStar();
        const after = offCentre();
        if (after && after.frac < 0.05) { ok = true; break; }
      }
      const fin = offCentre();
      mStatus(ok || (fin && fin.frac < 0.1)
        ? `<span class="l3">Centred</span> (${fin ? Math.round(Math.hypot(...fin.d)) : "?"} px from centre).`
        : `<span class="warn">Couldn't centre in 3 steps.</span> Recalibrate the mount nudges (or check for backlash / a mount that ignores small rates).`);
      ok = !!(fin && fin.frac < 0.1);
    } catch (err) {
      mStatus(`<span class="warn">Recentring stopped:</span> ${err.message}`);
      if (auto) setAuto(false);
    }
    M.busy = false; M.abort = false; setMountButtons();
    return ok;
  }

  function setAuto(on) {
    M.auto = on;
    clearInterval(M.autoTimer);
    if (on) {
      M.autoTimer = setInterval(() => {
        if (M.busy || S.collector || S.fieldLive || !mountReady()) return;
        const oc = offCentre();
        if (oc && oc.frac > 0.1 && Date.now() - M.lastAuto > 10000) { M.lastAuto = Date.now(); recentre(true); }
      }, 1000);
    }
    setMountButtons();
  }
  function setMountButtons() {
    const b = (id) => $(id);
    if (!b("btnMountCal")) return;
    b("btnMountCal").disabled = M.busy; b("btnMountRecentre").disabled = M.busy || !mountReady();
    b("btnMountStop").style.display = M.busy ? "" : "none";
    b("btnMountAuto").textContent = "Auto-recentre";
    b("btnMountAuto").classList.add("toggle"); b("btnMountAuto").setAttribute("aria-pressed", M.auto);
    b("btnMountAuto").disabled = !mountReady();
    // compact copies of the controls on the Calibrate and Collimate tabs
    const why = mountReady() ? "" : "Calibrate mount nudges on the Setup tab first";
    document.querySelectorAll(".proxy-recentre").forEach((x) => { x.disabled = M.busy || !mountReady(); x.title = why; });
    document.querySelectorAll(".proxy-autorecentre").forEach((x) => { x.disabled = !mountReady(); x.title = why; x.setAttribute("aria-pressed", M.auto); });
  }

  function initMount() {
    if (!$("btnMountCal")) return; // markup not present
    $("btnMountCal").onclick = calibrateMount;
    $("btnMountRecentre").onclick = () => recentre(false);
    $("btnMountStop").onclick = () => { M.abort = true; setAuto(false); mStatus("Stopping…"); };
    $("btnMountAuto").onclick = async () => {
      if (!M.auto && !await askConfirm("Auto-recentre will nudge the mount by itself whenever the star drifts more than 10 % off centre (never during a calibration measurement). Turn it on?", "Turn on")) return;
      setAuto(!M.auto);
    };
    // settings rows (kept out of app.js's setMap)
    const ids = { setMountRate: "mountRate", setMountMaxRate: "mountMaxRate", setMountPulse: "mountPulseMs", setMountSettle: "mountSettleMs" };
    $("btnSettings").addEventListener("click", () => { for (const [id, k] of Object.entries(ids)) if ($(id)) $(id).value = S.settings[k]; });
    $("btnSetSave").addEventListener("click", () => {
      for (const [id, k] of Object.entries(ids)) { const v = Number($(id)?.value); if (isFinite(v) && v > 0) S.settings[k] = v; }
      if (S.settings.mountRate > S.settings.mountMaxRate) S.settings.mountMaxRate = S.settings.mountRate;
      store.set("settings", S.settings);
    });
    mStatus(mountReady() ? `Mount calibrated ${new Date(M.cal.date).toLocaleDateString()}.` : "Not calibrated yet. Needs NINA's Advanced API plugin and a mount connected in NINA.");
    setMountButtons();
  }
  window.Mount = { M, recentre, calibrateMount, setAuto, pulse };
