  // ================================================================== UX layer: flow, shortcuts, freshness
  function goToNextStep() { showTab(calReady() ? "collimate" : "calibrate"); }

  // --- session stepper + tab marks
  function renderStepper() {
    const res = S.last?.res, connected = !!(S.dir || S.x?.api?.on || S.demo || S.replaying);
    const centred = !!(res?.ok && Math.hypot(res.fieldPos[0] - 0.5, res.fieldPos[1] - 0.5) <= 0.1);
    const n = S.hist.length, f = n ? Math.hypot(...mean(S.hist)) : null;
    const items = [
      { label: "Connected", done: connected, tab: "setup" },
      { label: "Star centred", done: centred, tab: "calibrate" },
      { label: "Defocused", done: !!res?.ok, tab: "setup" },
      { label: "Calibrated", done: calReady(), tab: "calibrate" },
      { label: f == null ? "Collimate" : S.starExcellentAt ? "Collimated" : `Collimating ${pct(f)} %`, done: !!S.starExcellentAt, now: f != null && !S.starExcellentAt, tab: "collimate" },
      { label: "Locked", done: !!X.lockDone, tab: "collimate", fold: "foldLock" },
      { label: "Field check", done: !!(X.coma.length && Math.hypot(...mean(X.coma)) < 0.05), now: !!X.coma.length, tab: "field" },
    ];
    const html = items.map((it, i) => `<a data-i="${i}" class="${it.done ? "done" : it.now ? "now" : ""}">${it.done ? "✓ " : ""}${it.label}</a>`).join("");
    if ($("stepper").innerHTML !== html) {
      $("stepper").innerHTML = html;
      $("stepper").querySelectorAll("a").forEach((a) => (a.onclick = () => { const it = items[+a.dataset.i]; showTab(it.tab); if (it.fold) $(it.fold).open = true; }));
    }
    $("markSetup").textContent = connected ? " ✓" : "";
    $("markCollimate").textContent = f == null ? "" : S.starExcellentAt ? " ✓" : ` ${pct(f)} %`;
    $("markField").textContent = items[6].done ? " ✓" : "";
  }

  // --- data freshness: status-pill age, stale field results
  function renderFreshness() {
    const pill = $("status"), connected = !!(S.dir || S.x?.api?.on);
    if (connected && S.lastFrameT) {
      const age = (Date.now() - S.lastFrameT) / 1000, exp = S.fieldLive ? S.settings.fieldExp : S.settings.donutExp;
      $("statusAge").textContent = `· last frame ${age < 60 ? Math.round(age) + " s" : Math.round(age / 60) + " min"} ago`;
      pill.classList.toggle("stale", age > Math.max(30, 3 * exp + 10));
    } else { $("statusAge").textContent = connected ? "· no frames yet" : ""; pill.classList.remove("stale"); }
    for (const [key, card, num] of [["coma", "comaCard", "comaNum"], ["tilt", "tiltCard", "tiltNum"]]) {
      const el = $(key + "Age"); if (!el) continue;
      const t = X[key + "T"], k = X[key].length;
      el.textContent = k ? `from ${k} frame${k > 1 ? "s" : ""}, last ${Math.round((Date.now() - t) / 1000)} s ago` : "";
      const stale = k && X.fieldT > t; // a newer frame couldn't be measured
      $(card).classList.toggle("stale-card", !!stale);
      $(key + "Stale").style.display = stale ? "" : "none";
    }
    // the daytime reference is only promoted once a star test has said "excellent" this session
    const b = $("btnDayRef");
    if (S.starExcellentAt) { b.classList.add("primary"); b.textContent = "Star test said excellent – save as reference"; }
    else { b.classList.remove("primary"); b.textContent = "Save as known-good reference"; }
  }

  // --- keyboard shortcuts (handy over remote desktop)
  function visibleWizardButton() {
    const tab = document.querySelector("main section.active")?.id;
    if (tab === "tab-calibrate" && S.wiz && !S.wiz.busy) return $("btnCalAction");
    if (tab === "tab-secondary" && S.day.wiz && !S.day.wiz.busy) return $("btnDayCalAction");
    for (const k of ["lock", "coma", "tilt"]) { const W = X.wiz[k]; if (W && W.active && !W.busy && $(k + "Wiz").offsetParent) return $(k + "Wiz").querySelector(".wz-act"); }
    if (tab === "tab-collimate") return $("btnAdjusted");
    return null;
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("glance").classList.contains("open")) { toggleGlance(false); return; }
    if (document.querySelector("dialog[open]") || e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = e.target.tagName;
    if (["INPUT", "SELECT", "TEXTAREA"].includes(tag)) return;
    const onControl = (["BUTTON", "A", "SUMMARY"].includes(tag) || e.target.getAttribute("role") === "tab") && e.target.offsetParent !== null;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if ((k === " " || k === "Enter") && !onControl) {
      const b = visibleWizardButton(); if (b && !b.disabled) { e.preventDefault(); b.click(); } return;
    }
    if (k === " " && $("glance").classList.contains("open")) { e.preventDefault(); $("btnAdjusted").click(); return; }
    if (k === "r") { const b = document.querySelector(".proxy-recentre"); if (b && !b.disabled) b.click(); else toast("Recentring needs the mount calibrated first (Setup tab)."); }
    else if (k === "n") $("btnNight").click();
    else if (k === "a") $("btnAudio").click();
    else if (k === "g") toggleGlance();
    else if (/^[1-7]$/.test(k)) { const tb = tabButtons()[+k - 1]; if (tb) showTab(tb.dataset.tab); }
  });

  // --- screw/bolt diagrams that match the user's scope (first screw by or opposite the focuser)
  function renderLayouts() {
    const L = store.get("layout", { primary: "top", secondary: "top" });
    document.querySelectorAll("g.bolt").forEach((g) => {
      const start = L[g.dataset.set] === "bottom" ? 90 : -90, a = ((start + 120 * +g.dataset.i) * Math.PI) / 180; // clockwise on screen
      const x = +g.dataset.cx + +g.dataset.r * Math.cos(a), y = +g.dataset.cy + +g.dataset.r * Math.sin(a);
      g.querySelector("circle").setAttribute("cx", x.toFixed(1)); g.querySelector("circle").setAttribute("cy", y.toFixed(1));
      const t = g.querySelector("text"); t.setAttribute("x", x.toFixed(1)); t.setAttribute("y", (y + +g.dataset.dy).toFixed(1));
    });
    document.querySelectorAll(".layout-caption").forEach((t) => {
      t.textContent = `${t.dataset.first} ${L[t.dataset.set] === "bottom" ? "opposite the focuser" : t.dataset.set === "primary" ? "nearest the focuser" : "on the focuser side"}, then clockwise`;
    });
    document.querySelectorAll(".layout-pick").forEach((row) => row.querySelectorAll("button").forEach((b) => {
      const on = (L[row.dataset.set] || "top") === b.dataset.pos; b.setAttribute("aria-pressed", on); b.setAttribute("aria-checked", on);
    }));
  }
  function setLayout(set, pos) { const L = store.get("layout", { primary: "top", secondary: "top" }); L[set] = pos; store.set("layout", L); renderLayouts(); }

  // --- first-run choices, folds, proxies
  function initUX() {
    if (!window.showDirectoryPicker) {
      $("choiceFolder").disabled = true;
      $("choiceFolderNote").textContent = "Not available in this browser (Firefox can't watch folders) – use NINA's Advanced API, or open the app in Edge/Chrome.";
    }
    $("choiceFolder").onclick = () => $("btnConnect").click();
    $("choiceApi").onclick = () => $("btnConnectApi").click();
    $("choiceDemo").onclick = () => $("btnDemo").click();
    // folds remember whether they were open
    const folds = store.get("folds", {});
    document.querySelectorAll("details[data-fold]").forEach((d) => {
      if (folds[d.dataset.fold] != null) d.open = folds[d.dataset.fold];
      d.addEventListener("toggle", () => { folds[d.dataset.fold] = d.open; store.set("folds", folds); });
    });
    document.querySelectorAll(".proxy-recentre").forEach((b) => (b.onclick = () => $("btnMountRecentre").click()));
    document.querySelectorAll(".proxy-autorecentre").forEach((b) => (b.onclick = () => $("btnMountAuto").click()));
    document.querySelectorAll(".proxy-recentre, .proxy-autorecentre").forEach((x) => { x.disabled = true; x.title = "Calibrate mount nudges on the Setup tab first"; });
    $("tabbtn-calibrate").addEventListener("tabshown", () => { if (S.last) { drawDonut(S.last.res, "calDonutCanvas"); drawStarPosition(); } else { const c = $("calDonutCanvas"); placeholder(c.getContext("2d"), c.width, c.height, "No frames yet"); } });
    // field: placeholders and stale markers
    for (const [key, card] of [["coma", "comaCard"], ["tilt", "tiltCard"]]) {
      const v = $(key + "Verdict");
      v.insertAdjacentHTML("afterend", `<div class="age-line" id="${key}Age"></div>`);
      $(key + "Num").insertAdjacentHTML("afterend", `<span class="chip" id="${key}Stale" style="display:none">stale – latest frame unusable</span>`);
      v.closest(".card").id = card;
    }
    $("comaNum").innerHTML = $("tiltNum").innerHTML = NODATA;
    const fc = $("fieldCanvas"); placeholder(fc.getContext("2d"), fc.width, fc.height, "Drop or open a focused frame, or turn on Live");
    const sc = $("secCanvas"); placeholder(sc.getContext("2d"), sc.width, sc.height, "Start a camera, watch a folder or open a photo");
    $("histFilter").insertAdjacentHTML("afterbegin", ""); // keep order
    document.querySelectorAll(".layout-pick button").forEach((b) => (b.onclick = () => setLayout(b.closest(".layout-pick").dataset.set, b.dataset.pos)));
    renderLayouts();
    renderStepper(); renderFreshness();
    setInterval(() => { renderStepper(); renderFreshness(); }, 1000);
    // tell the stepper when the lock check finishes
    $("btnLockStart").addEventListener("click", () => { X.lockDone = false; });
    const lw = X.wiz.lock, done0 = lw.start.bind(lw);
    lw.start = (steps, onDone, onCancel) => done0(steps, (c) => { X.lockDone = true; return onDone(c); }, onCancel);
    showTab("setup");
  }
