  // ================================================================== FOCUSER (NINA Advanced API)
  // Endpoints (Advanced API v2, base ninaURL):
  //   GET /equipment/focuser/info            -> Response {Position, IsMoving, IsSettling, Connected, Temperature, ...}
  //   GET /equipment/focuser/move?position=N -> absolute move, returns "Move started"
  //   GET /equipment/focuser/auto-focus      -> starts NINA autofocus ("Autofocus started"); ?cancel=true cancels
  //   GET /equipment/focuser/last-af         -> last AF report; Timestamp + CalculatedFocusPoint indicate a finished run
  const FZ = (S.focus = {
    pos: null, moving: false, focusPos: store.get("focusPos", null), ratio: store.get("focusStepsPerPx", null),
    lastSeen: null, busy: false, watch: null,
  });
  const fset = (k, d) => (S.settings[k] != null && S.settings[k] !== "" ? S.settings[k] : d);
  const fSteps = () => Math.max(1, Math.round(Number(fset("defocusSteps", 300))));
  const fDir = () => (Number(fset("defocusDir", 1)) < 0 ? -1 : 1);
  const fTargetR = () => Number(fset("targetDonutR", 40));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const focStatus = (html) => { const el = $("focStatus"); if (el) el.innerHTML = html; };

  async function fApi(path, params) {
    if (X.nina.mode !== "cors") {
      await ninaTest();
      if (X.nina.mode !== "cors") throw new Error("Focuser control needs to read NINA's replies, and this browser can't (cross-origin). Enable the Advanced API plugin's access-control / CORS option, or use the Test connection button for details.");
    }
    const r = await fetch(ninaURL(path, params), { cache: "no-store" });
    const j = await r.json();
    if (j.Success === false) throw new Error(j.Error || `NINA refused ${path}`);
    return j.Response;
  }
  async function focInfo() {
    const r = await fApi("/equipment/focuser/info");
    if (!r || r.Connected === false) throw new Error("No focuser connected in NINA.");
    FZ.pos = r.Position; FZ.moving = !!(r.IsMoving || r.IsSettling);
    renderFocus();
    return r;
  }
  async function focMoveTo(target) {
    target = Math.round(target);
    await fApi("/equipment/focuser/move", { position: target });
    const t0 = Date.now();
    await sleep(300);
    while (Date.now() - t0 < 180000) {
      const r = await focInfo();
      if (!r.IsMoving && !r.IsSettling) {
        if (Math.abs(r.Position - target) > Math.max(2, 0.01 * Math.abs(target))) focStatus(`<span class="warn">Focuser stopped at ${r.Position}, asked for ${target}.</span>`);
        return r.Position;
      }
      focStatus(`Moving… ${r.Position} → ${target}`);
      await sleep(400);
    }
    throw new Error("The focuser move timed out.");
  }
  function rememberFocus(p) { FZ.focusPos = p; store.set("focusPos", p); }

  async function focDefocus(steps = fSteps()) {
    const r = await focInfo();
    // only treat the current position as "in focus" if we're not already defocused from a remembered focus
    if (FZ.focusPos == null || Math.abs(r.Position - FZ.focusPos) < steps / 4) rememberFocus(r.Position);
    const target = FZ.focusPos + fDir() * steps;
    focStatus(`Defocusing ${steps} steps…`);
    await focMoveTo(target);
    S.hist = []; S.loggedCycle = false; FZ.lastSeen = null;
    focStatus(`Defocused to ${target} (focus remembered at ${FZ.focusPos}). Wait for a frame to check the donut size.`);
    announce("focus", "Defocused. Waiting for a donut.");
    return target;
  }
  async function focReturn(runAF = Number(fset("refocusAF", 0)) === 1) {
    if (FZ.focusPos == null) throw new Error("No in-focus position remembered yet – use Defocus first, or focus manually.");
    focStatus("Returning to focus…");
    await focMoveTo(FZ.focusPos);
    S.hist = [];
    if (!runAF) { focStatus(`Back at the remembered focus (${FZ.focusPos}).`); return FZ.focusPos; }
    let before = null;
    try { before = (await fApi("/equipment/focuser/last-af"))?.Timestamp ?? null; } catch { /* no previous AF */ }
    await fApi("/equipment/focuser/auto-focus");
    focStatus("NINA autofocus running…");
    const t0 = Date.now();
    while (Date.now() - t0 < 15 * 60000) {
      await sleep(3000);
      try {
        const af = await fApi("/equipment/focuser/last-af");
        if (af && af.Timestamp && af.Timestamp !== before) {
          const info = await focInfo();
          rememberFocus(info.Position);
          focStatus(`Autofocus finished – new focus ${info.Position}.`);
          return info.Position;
        }
      } catch { /* report not ready yet */ }
    }
    throw new Error("Autofocus didn't report a result within 15 minutes.");
  }

  // --- donut-size suggestion: radius grows roughly in proportion to the defocus distance
  function donutCheck() {
    const L = S.last, r = L?.res?.outer?.r;
    if (!L || L === FZ.lastSeen) return null;
    FZ.lastSeen = L;
    if (!r || FZ.pos == null || FZ.focusPos == null) return null;
    const d = Math.abs(FZ.pos - FZ.focusPos);
    if (d < 5 || r < 6) return null;
    const ratio = d / r; // steps per pixel of radius
    FZ.ratio = FZ.ratio ? 0.6 * FZ.ratio + 0.4 * ratio : ratio;
    store.set("focusStepsPerPx", FZ.ratio);
    renderFocus();
    return { r, d };
  }
  function suggestion() {
    const r = S.last?.res?.outer?.r, T = fTargetR();
    if (!r || !FZ.ratio || FZ.focusPos == null) return null;
    if (r >= T - 10 && r <= T + 10) return { ok: true, r };
    return { ok: false, r, steps: Math.max(10, Math.round(T * FZ.ratio)) };
  }
  async function applySuggestion() {
    const s = suggestion();
    if (!s || s.ok) return s;
    S.settings.defocusSteps = s.steps; store.set("settings", S.settings);
    await focMoveTo(FZ.focusPos + fDir() * s.steps);
    S.hist = []; FZ.lastSeen = null;
    focStatus(`Defocus changed to ${s.steps} steps (aiming for a ${fTargetR()} px radius donut).`);
    return s;
  }
  const waitFreshFrame = async (ms = 60000) => {
    const start = S.frames, t0 = Date.now();
    while (Date.now() - t0 < ms) { if (S.frames > start && S.last?.res?.outer) return S.last; await sleep(300); }
    throw new Error("No new frame arrived – is NINA taking exposures (Start exposures, or a snapshot loop)?");
  };

  function renderFocus() {
    if (!$("focPos")) return;
    $("focPos").textContent = FZ.pos == null ? "–" : String(FZ.pos);
    $("focFocusPos").textContent = FZ.focusPos == null ? "not set" : String(FZ.focusPos);
    const s = suggestion();
    $("focSuggest").innerHTML = !s ? "" : s.ok ? `<span class="l3">Donut size is good</span> (radius ${s.r.toFixed(0)} px).`
      : `<span class="warn">Donut radius ${s.r.toFixed(0)} px</span> – aim for about ${fTargetR()} px. Suggested defocus: <b>${s.steps} steps</b>.`;
    $("btnFocAdjust").disabled = !s || s.ok;
  }
  const guard = (fn) => async () => {
    if (FZ.busy) return;
    FZ.busy = true;
    try { await fn(); } catch (err) { focStatus(`<span class="warn">${err.message}</span>`); }
    finally { FZ.busy = false; renderFocus(); }
  };

  function focSequence() {
    const W = X.wiz.focus;
    W.start([
      { label: "Defocus", button: "Defocus", text: "Centre a bright star while <b>in focus</b>, keep NINA taking exposures, then click <b>Defocus</b>. The current position is remembered as focus.",
        run: async () => { await focDefocus(); } },
      { label: "Check donut size", button: "Check", text: "Waiting for a donut. Click <b>Check</b>; the app will adjust the defocus once if the donut is too small or too big.",
        run: async (c, W2) => {
          W2.progress(0.3, "Waiting for a frame…"); await waitFreshFrame(); donutCheck();
          const s = suggestion();
          if (s && !s.ok) { W2.progress(0.6, "Adjusting defocus…"); await applySuggestion(); await waitFreshFrame(); donutCheck(); }
          W2.progress(1, "");
        } },
      { label: "Collimate", button: "I've finished collimating", text: "Go to the <b>Collimate</b> tab and follow the bolt instructions until it reads <b>Excellent</b> (under 2 %). Then come back and click the button.",
        run: async () => {
          const N = S.settings.average, n = S.hist.length;
          if (n < Math.min(N, 3)) throw new Error("Not enough settled frames yet – let the average fill up first.");
          const f = Math.hypot(...mean(S.hist));
          if (f >= 0.02) throw new Error(`Not there yet: the shadow is ${(f * 100).toFixed(1)} % off-centre. Keep collimating (or click again once it's green).`);
        } },
      { label: "Refocus", button: "Refocus", text: `Click <b>Refocus</b> to go back to the remembered focus${Number(fset("refocusAF", 0)) === 1 ? " and run NINA's autofocus" : ""}.`,
        run: async () => { await focReturn(); } },
      { label: "Focused-field check", button: "Start field check", text: "Set NINA's exposure for a star-rich field (10–30 s) and click <b>Start field check</b>. This switches on Live mode in the Field check tab.",
        run: async () => {
          if (!S.fieldLive && $("btnFieldLive")) $("btnFieldLive").click();
          const nav = document.querySelector('nav button[data-tab="field"]'); if (nav) nav.click();
        } },
    ], () => {
      logHistory({ type: "cal", what: "Focus sequence: defocus → collimate → refocus completed" });
      announce("focus", "Back in focus. Field check is live.");
      return "<b>Done.</b> You're back in focus and the focused-field check is running.";
    });
  }

  function initFocuser() {
    if (!$("focusCard")) return;
    X.wiz.focus = makeWizard("focWiz");
    $("btnFocRead").onclick = guard(async () => { const r = await focInfo(); focStatus(`Focuser: ${r.DisplayName || r.Name || "connected"}, position ${r.Position}${isFinite(r.Temperature) ? `, ${Number(r.Temperature).toFixed(1)} °C` : ""}.`); });
    $("btnFocDefocus").onclick = guard(() => focDefocus());
    $("btnFocReturn").onclick = guard(() => focReturn());
    $("btnFocAdjust").onclick = guard(applySuggestion);
    $("btnFocSetHere").onclick = guard(async () => { const r = await focInfo(); rememberFocus(r.Position); focStatus(`Focus position set to ${r.Position}.`); });
    $("btnFocSeq").onclick = () => { if (X.wiz.focus.active) return; focSequence(); };
    FZ.watch = setInterval(() => { if (donutCheck()) renderFocus(); }, 1000);
    renderFocus();
  }
