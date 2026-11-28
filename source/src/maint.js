  // ================================================================== backup, diagnostics, version
  const APP_VERSION = "__APP_VERSION__";
  const enc = new TextEncoder();

  // --- keep the last few frames in memory so a diagnostic bundle can include them
  S.frameRing = { donut: [], field: [] };
  function rememberFrame(img, name) {
    const kind = S.fieldLive ? "field" : "donut", ring = S.frameRing[kind];
    ring.push({ img, name, t: Date.now() });
    while (ring.length > (kind === "donut" ? 3 : 1)) ring.shift();
  }

  // --- minimal FITS writer (16-bit, as NINA saves) so frames round-trip through Replay
  function fitsBytes(img) {
    const cards = [], card = (k, v, c = "") => {
      const val = typeof v === "boolean" ? (v ? "T" : "F").padStart(20) : typeof v === "string" ? `'${v.replace(/'/g, "''").slice(0, 60)}'`.padEnd(20) : String(v).padStart(20);
      cards.push((k.padEnd(8) + "= " + val + (c ? " / " + c : "")).slice(0, 80).padEnd(80));
    };
    card("SIMPLE", true); card("BITPIX", 16); card("NAXIS", 2); card("NAXIS1", img.w); card("NAXIS2", img.h);
    card("BZERO", 32768); card("BSCALE", 1);
    const skip = /^(SIMPLE|BITPIX|NAXIS\d*|BZERO|BSCALE|EXTEND|END|COMMENT|HISTORY)$/;
    for (const [k, v] of Object.entries(img.hdr || {})) if (!skip.test(k) && k.length <= 8 && (typeof v === "number" || typeof v === "string")) card(k, v);
    card("CREATOR", "Collimation Assistant " + APP_VERSION);
    cards.push("END".padEnd(80));
    while (cards.length % 36) cards.push(" ".repeat(80));
    const head = enc.encode(cards.join("")), n = img.w * img.h;
    const dataLen = Math.ceil((n * 2) / 2880) * 2880, out = new Uint8Array(head.length + dataLen), dv = new DataView(out.buffer, head.length);
    out.set(head, 0);
    for (let i = 0; i < n; i++) dv.setInt16(i * 2, Math.max(0, Math.min(65535, Math.round(img.data[i]))) - 32768, false);
    return out;
  }

  // --- tiny tar writer: one downloadable file holding frames + JSON
  function tar(files) {
    const blocks = [];
    for (const { name, bytes } of files) {
      const h = new Uint8Array(512), put = (s, off) => h.set(enc.encode(s), off);
      put(name.slice(0, 99), 0); put("0000644\0", 100); put("0000000\0", 108); put("0000000\0", 116);
      put(bytes.length.toString(8).padStart(11, "0") + "\0", 124);
      put(Math.floor(Date.now() / 1000).toString(8).padStart(11, "0") + "\0", 136);
      put("        ", 148); put("0", 156); put("ustar\0", 257); put("00", 263);
      let sum = 0; for (const b of h) sum += b;
      put(sum.toString(8).padStart(6, "0") + "\0 ", 148);
      blocks.push(h, bytes, new Uint8Array((512 - (bytes.length % 512)) % 512));
    }
    blocks.push(new Uint8Array(1024));
    return new Blob(blocks, { type: "application/x-tar" });
  }
  const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  function saveBlob(blob, name) { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
  const strip = (o) => JSON.parse(JSON.stringify(o ?? null, (k, v) => (v instanceof Float32Array || v instanceof Uint8Array || ["crop", "thumb", "img", "data", "timer", "stream", "video"].includes(k) ? undefined : v)));

  function allStored() {
    const out = {};
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith("collim.")) out[k] = localStorage.getItem(k); }
    return out;
  }

  // --- diagnostic bundle
  function diagnosticBundle() {
    const files = [], diag = {
      app: APP_VERSION, saved: new Date().toISOString(), userAgent: navigator.userAgent, page: location.protocol,
      source: { folder: S.dir?.name ?? null, api: !!S.x?.api?.on, ninaMode: S.x?.nina?.mode ?? null, demo: !!S.demo, replaying: !!S.replaying, fieldLive: !!S.fieldLive },
      settings: S.settings, calibrations: { star: S.cal, coma: S.x?.comaCal, tilt: S.x?.tiltCal, daySecondary: S.day?.cal?.sec, dayPrimary: S.day?.cal?.pri, dayReference: S.day?.ref, mount: window.Mount?.M?.cal ?? null },
      lastDonut: strip(S.last?.res), averaging: { hist: S.hist, effN: effN(), recent: S.recent }, series: (S.series || []).slice(-200),
      field: { coma: S.x?.coma, tilt: S.x?.tilt }, day: strip(S.day?.last?.r), focuser: strip(S.focus), mount: strip(window.Mount?.M),
      messages: S.messages, history: (S.x?.history || []).slice(-300), frames: [],
    };
    for (const kind of ["donut", "field"]) for (const f of S.frameRing[kind]) {
      const name = `frames/${kind}_${new Date(f.t).toISOString().slice(11, 19).replace(/:/g, "")}_${(f.name || "frame").replace(/[^\w.-]/g, "_").replace(/\.(fits?|fts)$/i, "")}.fits`;
      files.push({ name, bytes: fitsBytes(f.img) }); diag.frames.push(name);
    }
    files.unshift({ name: "diagnostics.json", bytes: enc.encode(JSON.stringify(diag, null, 1)) });
    files.push({ name: "README.txt", bytes: enc.encode("Collimation Assistant diagnostic bundle.\nframes/ can be played back with Collimate → More → Replay a folder (extract the .tar first).\n") });
    saveBlob(tar(files), `collimation-diagnostics-${stamp()}.tar`);
    toast(`Diagnostic bundle saved (${diag.frames.length} frame${diag.frames.length === 1 ? "" : "s"}).`);
  }

  // --- full backup / restore of everything the app stores in this browser
  function exportAll() {
    const data = { app: "collimation-assistant", version: APP_VERSION, saved: new Date().toISOString(), storage: allStored() };
    saveBlob(new Blob([JSON.stringify(data, null, 1)], { type: "application/json" }), `collimation-backup-${stamp()}.json`);
    store.set("lastBackup", Date.now()); renderBackupStatus();
  }
  async function importAll(file) {
    let data;
    try { data = JSON.parse(await file.text()); if (data.app !== "collimation-assistant" || !data.storage) throw new Error("not a Collimation Assistant backup"); }
    catch (err) { toast("Restore failed: " + err.message, 8000, true); return; }
    const keys = Object.keys(data.storage).filter((k) => k.startsWith("collim."));
    if (!await askConfirm(`Restore ${keys.length} saved items from ${new Date(data.saved).toLocaleString()} (version ${data.version})?\nThis replaces the calibrations, references, history and settings in this browser. The page reloads afterwards.`, "Restore", true)) return;
    if (S.demo) stopDemo();
    for (const k of Object.keys(allStored())) localStorage.removeItem(k);
    for (const k of keys) localStorage.setItem(k, data.storage[k]);
    location.reload();
  }
  function renderBackupStatus() {
    const t = store.get("lastBackup", null);
    $("backupStatus").textContent = (t ? `Last backup ${new Date(t).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}.` : "Not backed up yet.") +
      " Calibrations and history live only in this browser – clearing browser data or moving PC would lose them.";
  }

  function initMaint() {
    $("btnBackup").onclick = exportAll;
    $("fileRestore").onchange = (e) => { if (e.target.files[0]) importAll(e.target.files[0]); e.target.value = ""; };
    $("btnDiag").onclick = diagnosticBundle;
    document.querySelectorAll(".app-version").forEach((el) => (el.textContent = APP_VERSION));
    renderBackupStatus();
  }
  window.Maint = { fitsBytes, tar, diagnosticBundle, exportAll, allStored, APP_VERSION };
