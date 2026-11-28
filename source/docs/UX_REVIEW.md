# Newtonian Collimation Assistant: UX review

Build reviewed: `dist/Collimation-Assistant.html` (built 28 Nov 2026), opened with headless Chrome and run through its own simulations: Demo mode, the full 7-step calibration wizard, synthetic focused-field frames, the simulated daytime focuser camera, Settings, History and Night mode. I took screenshots at 1600x1000, 1366x768, 1024x768 and 390x844. They are in `review/shots/` and named `<width>_<nn>_<state>.png`. The capture script is `review/shoot.py`.

## Executive summary

1. **Night mode works against its own purpose.** It is a `multiply` red overlay. That keeps the donut at full 255-red brightness, and it turns the "good" green (`#3ecf8e` becomes `#3e0000`, contrast 1.17:1) and the cyan star outline into near-black. So the "Centred" and "excellent" signals vanish, and primary and secondary buttons look the same.
2. **Demo mode writes into real data.** A demo calibration overwrites the saved bolt calibration (`store.set("cal")`), and demo readings are logged to the persistent History with no demo flag.
3. **The main action is not the biggest thing on the screen.** In the Collimate tab, the bolt instruction ("Turn bolt A 7/16 turn anticlockwise") is 24 px, while the % figure is 76 px. Meanwhile the right column stacks 7 cards and runs about 2,000 px tall, so the tools you need while turning bolts sit 2 to 3 screens down.
4. **The layout breaks at the sizes you actually use.** At 1366x768 (remote desktop) the header wraps to two rows, so 183 px of chrome sits above the content, and the calibration **Measure** button falls below the fold. At 390 px the tab bar makes the whole page 613 px wide and scroll sideways.
5. **The order is unclear and too much is shown at once.** Tab "1 · Collimate" can't give bolt instructions until tab "2" has been done. Advanced tools (NINA control, focuser, mount, drift, lock check) are all shown all the time. There are no keyboard shortcuts for a remote-desktop user, and accessibility has gaps: no ARIA tab semantics, the toast isn't announced, and colour is the only key for overlays.

---

## Findings by severity

### Critical

**C1. Night mode inverts the meaning of the colours and doesn't protect dark adaptation**
- *Where:* every tab. See `1600_08_night_collimate.png`, `1600_08b_night_calibrate.png`, `1600_08c_night_field.png`. Code: `#nightOverlay{background:#ff0000;mix-blend-mode:multiply}`.
- *What:* multiplying by pure red keeps only the R channel. Measured contrast against the panel in night mode:
  - good green: 1.17:1 (invisible)
  - cyan: 1.18:1
  - accent blue: 1.57:1
  - muted text: 2.07:1
  - primary button fill (`#240000` on `#140000`): 1.04:1
  - bad red, by contrast, stays at full 5.1:1

  So the status colours run backwards: *worse* states get *brighter*. "Centred" in the calibrate live view is unreadable. The cyan star disc and orange shadow ring end up the same red, so the caption "Cyan: star disc · Orange: secondary shadow · Yellow arrow…" describes nothing. The donut itself is drawn at full 255 red, which is the brightest thing on the screen, and it is exactly what wrecks dark adaptation.
- *Why it matters:* this is the mode for the actual use case: at the scope, eyes adapted, glancing from the back of the tube.
- *Fix:* drop the overlay. Add a real `body.night` theme that redefines the tokens with luminance steps inside the red channel, for example:
  ```css
  body.night{--bg:#000;--panel:#0d0000;--panel2:#160000;--line:#3a0000;--text:#ff4a3a;--muted:#a3261c;
    --accent:#ff6a50;--good:#ff7a5c;--ok:#d9402c;--warn:#b02a1c;--bad:#7a160e;--cyan:#ff5a40;--orange:#c43020;--yellow:#ff8060}
  ```
  Here "good" is the *brightest* step, and each level also carries a shape or label (see A4). Make primary buttons use `outline:2px solid var(--accent)` rather than a fill.
  Canvases need their own palette: have the drawing code read `getComputedStyle(document.body).getPropertyValue('--cyan')` and friends. Also apply a brightness cap: render star pixels with `globalAlpha≈0.5` or a gamma stretch to ≤ `#a00000` in night mode.
  Add a dimmer slider (Settings → Night brightness, 20–100%) applied as `filter:brightness()` on `main`.

**C2. Demo mode overwrites the real bolt calibration and fills History with fake data**
- *Where:* Calibrate tab and History. In `app.js:475`, `store.set("cal", S.cal)` runs whether or not `S.demo` is set. `extras.js:142` `logHistory()` has no demo check. You can see the effect in `1600_05_history.png`: the "Star collimation 7.6 %", "Calibration" and "Daytime check" entries all come from the demo run.
- *Why it matters:* a user who tries the demo on a cloudy night loses the real calibration they spent 5 minutes on at the scope. The next clear night they get confidently wrong bolt instructions with no warning. The drift and history charts get polluted too.
- *Fix:*
  - In demo mode, keep state in a separate namespace (`collim.demo.*`), or simply skip `store.set` for `cal`, `history`, `drift` and `dayRef` while `S.demo` is set.
  - Stamp every history entry with `src:"demo"|"live"|"replay"` and filter demo entries out by default.
  - Before a demo calibration starts and a real one exists, show "Demo calibrations aren't saved".
  - Show a persistent banner across the top of `main` while the demo runs: "DEMO – simulated scope. Nothing is saved." Today the only cue is a 14-px pill.

### High

**H1. The bolt instruction is visually weaker than the % number. It should dominate.**
- *Where:* Collimate, `#advice`. See `1600_01b_collimate_calibrated.png`.
- *What:* "Turn bolt A 7/16 turn anticlockwise" is 24 px bold inside a 20-px advice box. The % figure is 76 px. From 1–2 m away at the back of the tube, the % is readable and the instruction is not. The numbers that matter (bolt letter, fraction, direction) are not set apart from the sentence.
- *Fix:* when a calibration exists and the reading has settled, show an "instruction block":
  - a bolt letter tile, 96 px, in that bolt's label colour and drawn from the same SVG as the bolt diagram
  - the fraction at 64 px tabular
  - a rotation glyph (↺/↻) at 64 px plus the word "ANTICLOCKWISE"
  - the "Or, more precisely…" line as a collapsed `<details>`

  Reduce the % to 48 px and move it beside the instruction. Optionally add a full-screen "Glance view" (key `G`) that shows only the donut, the instruction block and a settle bar.

**H2. The Collimate right column is about 2,000 px of mixed-purpose cards**
- *Where:* `1600_01_collimate_demo_full.png`. At 1366 wide, `#demoBolts` sits at y=2204 px, and the document is 2,321 px tall.
- *What:* seven cards are stacked, all always open, all with the same visual weight:
  - Shadow offset
  - History
  - NINA control
  - Focuser
  - Lock-screw check
  - Altitude & temperature drift (a 260-px empty black canvas reading "not enough data yet")
  - Demo bolts

  Each card adds paragraph-length help text. In demo mode, the simulated bolts you are meant to turn sit three screens below the donut they affect.
- *Fix:* see the "Collimate tab density" section.

**H3. The tab order contradicts the workflow**
- *Where:* nav. See `1600_01_collimate_demo.png`, where the advice reads "Run **Calibrate bolts** once…".
- *What:* "1 · Collimate" can't give bolt instructions until "2 · Calibrate bolts" is done. Focus/defocus (a prerequisite) lives in a card *inside* Collimate. "Daytime" uses a different naming scheme. Mount recentring, needed during both calibrating and collimating, lives only in the Calibrate tab.
- *Fix:* see the "Information architecture" section.

**H4. At 1366x768 the primary wizard action falls below the fold**
- *Where:* `1366_02b_calibrate_mid.png`. Header wraps (`1366_01_collimate_demo.png`): Night mode and Settings drop to a second row, so `main` starts at y=183. The calibration **Measure** button spans y=742–801 in a 768-px viewport. The donut canvas is cut off as well.
- *Why it matters:* remote desktop at 1366x768 or smaller is a primary context. You'd be scrolling with cold hands for the one button you press seven times.
- *Fix:*
  - Make the header one row that never wraps: shorten the button labels to "Folder", "NINA API" and "Demo", and turn Audio, Night and Settings into 44x44 icon toggles with `aria-label`.
  - Make the wizard actions `position:sticky;bottom:0` inside the wizard card, on a `var(--panel)` background.
  - Collapse the 7-item step list to a single line ("Step 2 of 7 · Bolt A: turn and measure"), expandable.
  - Bind **Space/Enter** to Measure while the wizard is active (see A2).

**H5. Field check mixes results from different frames without saying so**
- *Where:* `1600_03b_field_live.png`. "Result" says `demo_0087.fits · 0 stars measured · Too few stars`, while the cards below show **18.5 %** coma and **16.1 %** tilt from earlier frames. Demo mode keeps feeding *defocused* frames into Field Live, so the canvas shows a donut under the heading "In-focus frame".
- *Fix:*
  - Each metric card should say where its number came from: "from 3 frames, last 12 s ago".
  - When the latest frame is rejected, grey out the bignum (`opacity:.5`) and add a "stale" chip.
  - In demo mode with Field Live on, feed `Core.synthField` frames rather than donuts. Or stop the demo feeding Field Live and show "Demo doesn't simulate focused fields".

**H6. Empty states are big black voids**
- *Where:* `1600_00_firstrun.png` (a 720x720 black canvas, a dash "–" that reads as a bar, an empty History chart showing "9 %") and `1600_03a_field_empty.png` (a black canvas, empty "Star size" and "Diagnosis" headings).
- *Fix:*
  - Draw a placeholder on the canvas: a faint dashed donut outline and the text "No frames yet. Connect NINA or try Demo", with the two buttons beneath.
  - Replace `–` with "—" at 50% opacity plus the label "no reading".
  - Hide the History, Drift, FWHM and Diagnosis blocks until they have data. Show one line instead ("Appears after the first settled reading").

### Medium

**M1. Disabled and secondary buttons are indistinguishable from each other**
- *Where:* Collimate: "Analyse a FITS file…" looks disabled but isn't. It is a `<button>` inside `label.muted`, so it inherits grey text (`1600_01_collimate_demo.png`). Calibrate: the disabled "Recentre now" is a dim blue primary, and "Auto-recentre: off" is grey (`1600_02_calibrate_pre.png`). Focuser: "Apply suggested defocus" is disabled.
- *Fix:*
  - Take the button out of the `label.muted` wrapper and use a plain `<button>`.
  - Style disabled buttons as `background:transparent;border-style:dashed;color:var(--muted)`, and add a `title` or adjacent text explaining *why*: "Calibrate mount nudges first".
  - Show toggle buttons (Auto-recentre, Audio, Live) as switches with `aria-pressed`, not text like "off".

**M2. Primary and destructive buttons are styled inconsistently**
- **Too many primaries.** Several cards have more than one primary button. Focuser has "Defocus for star test" and "Full sequence…", NINA has "Start exposures" next to the header's "Connect NINA folder". So the primary colour stops meaning "do this next".
- **Live is green only in one place.** It is primary blue in `03a` and a one-off green in `03b`.
- **"Save as known-good reference" is promoted when it shouldn't be.** It is primary-blue (`1600_04_day.png`) even while the reading is "Needs a small tweak" and no star test has been done. That is the riskiest action on the tab.
- **Destructive buttons look ordinary.** "Clear", "Clear history" and "Clear drift data" look the same as every other button.
- *Fix:*
  - Allow one primary per card, and make it state-driven (the "next step").
  - Add `button.danger{border-color:var(--bad);color:var(--bad)}`.
  - Make "Save reference" secondary until a star test in the same session has settled below 2%. Then promote it, with the text "Star test said 1.4 %, save as reference?".

**M3. Wording is inconsistent**
- "Restart average" appears with two labels (Collimate: "I've adjusted – restart average"; Field and Day: "Restart average").
- "Calibrate" means four different wizards.
- "Gain" means both "Correction gain" and the NINA camera "Gain" in the same dialog.
- "History" is both a card in Collimate and a tab.
- "Daytime: focuser view" breaks the numbering.
- Tick and cross marks mix "✓" with green text alone.
- *Fix:*
  - Rename "Correction gain" to "Correction strength".
  - Rename the Collimate card to "Recent readings".
  - Use consistent button verbs: "Calibrate ▸ <thing>", "Reset average".
  - Rename the tab "Daytime check".

**M4. The Settings dialog is a 30-field single list, and Save sits off-screen**
- *Where:* `1600_07_settings.png` and `390_07_settings.png`. At 390 px the fixed 160-px input column squeezes the labels to three lines.
- *Fix:*
  - Group the fields into `<details>` sections (Measurement, Audio, NINA connection, Camera, Focuser, Mount), open the first.
  - Make the Save/Cancel row `position:sticky;bottom:0`.
  - At under 500 px, use `dialog label{grid-template-columns:1fr}`.
  - Show inline validation. Values ≤0 are currently dropped silently (`app.js` save handler).
  - Add "Test connection" next to Host/Port.

**M5. The History chart's thresholds have no labels, and the axes are minimal**
- *Where:* `1600_01b…` and `1600_05_history.png`.
- *What:* the dashed lines carry no labels on the canvas; the caption below explains them instead. There is a single y-label ("11 %" / "8 %") and no time axis in the Collimate chart. Calibration entries don't appear as markers. The dates are US-format (it follows the browser locale, so check this on the real machine).
- *Fix:*
  - Label the lines on the canvas ("2 % excellent", "5 % good").
  - Draw "I've adjusted" marks as vertical ticks. They are already stored as `mark`.
  - Add 3–4 y gridlines.
  - Format dates with `toLocaleString(undefined,{dateStyle:'short',timeStyle:'short'})`.
  - Show calibration and lock events as glyphs on the History chart.

**M6. Toasts are the main error channel. They are transient, cover content, and aren't announced.**
- *Where:* `1600_03b_field_live.png`: the toast covers the canvas caption. Errors such as "Lost contact with NINA" and "Camera unavailable" disappear after 3.5–9 s, while the user is at the back of the tube.
- *Fix:*
  - Show connection loss as persistent state in the status pill, with a red dot and a "Reconnect" button, and announce it through audio when Audio is on.
  - Put the toast container at `bottom:18px;right:18px` with `role="status" aria-live="polite"`, and add a close button.
  - Keep a small "Messages" log next to the status pill.

**M7. Colour meaning collides across views**
- The bolt labels use A = cyan, B = orange, C = green.
- In the donut overlay, cyan = star disc and orange = shadow.
- Across the app, green = good.
- In the daytime view, lime = primary reflection.

So "orange B" and "orange shadow" sit side by side.
- *Fix:* give the bolt labels a neutral, shape-based identity: white tiles carrying the letters A/B/C, and draw the same tiles in the advice block. Keep cyan, orange and yellow for overlays only.

### Low

- **L1. The status pill is undersized.** It is 15 px muted text in a 520-px-max pill, and it is the only place that tells you whether frames are arriving. Add the "last frame: 3 s ago" age, and turn the pill amber after 3× the exposure time with no frame.
- **L2. "Clear" is enabled when there's nothing to clear.** It is active while the calibration shows "None yet" (`1366_02_calibrate_pre_viewport.png`). Disable it when there is no calibration.
- **L3. The wizard progress label is misleading.** It shows "Measuring: 8/8 good frames" while waiting for the user to turn a bolt (`1600_02b_calibrate_mid.png`). Change it to "Waiting for you – turn bolt A, then Measure".
- **L4. The empty demo-bolts grid flashes.** It renders `display:none` on a `.card` with `margin-top` missing: `demo-panel` has no top margin in the stack (`1600_01_collimate_demo_full.png`, last card hugs the drift card). Add `margin-top:16px`.
- **L5. The SVG diagrams use hard-coded hex** (`#141821`, `#2a3044`), so they won't follow a proper night theme. Use `fill="var(--panel)"` and the like.

---

## Information architecture and flow across tabs

Today the tabs are tool buckets: 1 Collimate, 2 Calibrate, 3 Field, Daytime, History, Help. The real night session runs like this:

connect → centre star → defocus → (calibrate once) → collimate loop → lock check → refocus → field check.

Recommendations:
1. **Rename and reorder the tabs to match the session:**
   - **Setup** (connect, NINA exposures, focuser defocus, mount calibration)
   - **Calibrate** (marked "✓ done 28 Nov" once a calibration exists)
   - **Collimate**
   - **Field check**
   - then a visual separator, then **Daytime check**, **History**, **Help**

   Show a tick or a dot on each tab label for the state of that step.
2. **Add a slim "session stepper" under the nav:**
   ```
   Connected ✓ · Star centred ✓ · Defocused ✓ · Calibrated ✓ · Collimating 4.1 % · Locked – · Field –
   ```
   Each item links to the right tab and card. This replaces the scattered "Run X first" advice texts.
3. **Make mount recentring a compact widget wherever a live donut shows** (Calibrate and Collimate): "Recentre" button plus auto toggle. Today it lives only in Calibrate, while the Collimate advice says "Recentre the star if it moves".
4. **The Full sequence… wizard is the real happy path, so promote it.** Make it the first-run call to action instead of burying it as the second primary in the Focuser card.

## Collimate tab density

Split the right column into three tiers:
1. **Always visible ("do now"):**
   - the instruction block (H1)
   - the % with its settle bar ("8/12 frames" as a progress bar, not text)
   - **I've adjusted** as a full-width 64-px button, bound to key `A`
   - an inline Recentre button
2. **Collapsed `<details>` with one-line summaries:**
   - "Recent readings ▸ 8.5 % → 4.1 % over 6 adjustments"
   - "Lock-screw check ▸ not run"
   - "Focuser ▸ at 12 340, focus remembered"
   - "NINA exposures ▸ running, 2 s"
   - "Drift ▸ 0 frames (needs several altitudes)"

   Keep their open/closed state in localStorage.
3. **Move to Setup or Help:**
   - the explanatory paragraphs in the NINA and Focuser cards (replace them with a `?` icon tooltip)
   - "Replay saved frames / folder" and "Analyse a FITS file" (into an overflow "⋯ More" menu)

In demo mode, put the simulated bolts *directly under* the instruction block, since that is the whole point of the demo.

Expected result: the right column fits in under 700 px at 1366x768, with nothing important below the fold.

## Readability at a distance

- The text that tells you what to do should be the largest on screen: see H1. Target bolt letter ≥ 96 px, fraction and direction ≥ 64 px, % ≥ 48 px.
- Today the verdict ("Needs a small tweak", 24 px) changes colour only. Add a big settle and level bar, a 5-segment meter (bad / adjust / ok / good / excellent) under the %, so the state can be read from shape and position at 2 m.
- Use `font-variant-numeric:tabular-nums` on the advice block too: the fractions in "7/16" currently shift width as values change.
- Offer an optional **Glance view** (`G` key or a button): full-screen black, the donut at its largest, and the instruction block. That serves both the remote-desktop thumbnail and standing at the tube.
- Audio already exists, but it's a click-through in the header. Suggest it as the default when the user clicks "I've adjusted" for the first time ("Want spoken instructions?").

## Night mode

See C1 for the core fix. In addition:
- Persist night mode per device (already done), and apply it before first paint: inline `<script>` in `<head>` that sets `document.documentElement.classList.add('night')` from localStorage, so a daylight-white flash doesn't hit dark-adapted eyes on load.
- Make the night toggle state visible: today only a red border distinguishes on from off (`1600_08_night_collimate.png`). Use `aria-pressed` and a moon icon.
- Dialogs, the native `<select>` dropdowns and `confirm()` prompts are not covered by the overlay or by a theme. Native `confirm()` renders as bright OS chrome. Replace them with in-app `<dialog>`s, and set `color-scheme:dark` on `:root`.
- The canvas colours need night variants, and the white donut needs to be dimmed (see C1).

## Responsive behaviour

- **1600x1000:** good. The two-column grid works.
- **1366x768** (`1366_*`):
  - the header wraps to two rows, orphaning Night mode and Settings on the left of row 2
  - the donut is cut at the bottom
  - the wizard Measure button is below the fold (H4)
- **1024x768** (`1024_01_collimate_demo.png`): the status pill drops to its own row and "Analyse a FITS file…" wraps alone. It is still two columns, which is acceptable.
- **390x844** (`390_01_collimate_demo.png`):
  - the header uses 330 px (40% of the screen)
  - the nav is `display:flex` without `overflow-x:auto`, so the document is **613 px wide** and the whole page scrolls sideways; "Help" sits at x=540–613
  - the tab labels wrap to 3 lines
  - on Calibrate, "Start calibration" is at y≈2,227 px
- *Fixes:*
  - `nav{overflow-x:auto;scrollbar-width:none;white-space:nowrap}` plus `nav button{flex:none}`.
  - At under 700 px, put the connection buttons into a "Connect ▾" menu and Audio, Night and Settings into icons.
  - Swap the `.grid` order on narrow screens: for Calibrate, put the wizard first. Use `order:-1` on the wizard card under `@media (max-width:1000px)`.
  - Cap `#donutCanvas` at `max-height:calc(100vh - <header>)`. It already does this, but the 250-px allowance is wrong once the header wraps. Make the header one row and measure it with a CSS variable.

## First-run and onboarding

- First run (`1600_00_firstrun.png`) shows three equal-weight connect options, a black square, and an advice box with a 4-step sentence. No question gets answered up front: "which connect method do I want?" (it depends on the browser, Firefox vs Chrome).
- *Fix:* replace the empty donut card with a **first-run panel**:
  1. "How do frames reach this app?" Offer two big choices with one-line explanations: "NINA saves to a folder on this PC (Chrome/Edge)" or "NINA's Advanced API (any browser / another device)". Detect `window.showDirectoryPicker` and grey out the option that won't work, with the reason.
  2. "Not at the scope? **Try the demo**".
  3. A link to Help → One-time setup.

  Once connected, show the session stepper (see the IA section).
- On reconnect, the hidden `#btnReconnect` appears. Make it the primary button and say which folder it is ("Reconnect to *2026-11-28*").

## Error and empty states

- **Silent failures:** bad Settings values are dropped without feedback (M4). If the folder scan is slow, all you get is an 8-s toast.
- **Stale data:** see H5. Every live metric needs a "last updated" age, and should grey out after N × exposure.
- **Connection loss:** NINA API failures stop after 5 fails, with only a toast and the status text (`extras.js:528`). Make it persistent and actionable (M6), and speak it if Audio is on.
- **Empty charts:** hide them or replace them with one line (H6). The drift card's 260-px black canvas with "not enough data yet" in 11-px text is the worst example (`1600_01_collimate_demo_full.png`).
- **Destructive confirms** use native `confirm()`, which is bright and unstyled at night. Use an in-app dialog, and offer undo where cheap ("History cleared · Undo" for 10 s).

## Consistency of buttons and terminology

Summary of M1–M3 and M7:
- One primary per card, chosen by state.
- A `danger` variant for Clear/Delete.
- Toggles as switches with `aria-pressed`.
- Disabled buttons that look disabled and say why.
- Rename "Correction gain", the "History" card, "Daytime: focuser view" and "Restart average".
- Bolt label colours kept separate from overlay and status colours.
- "…" only on buttons that open a picker or dialog. This is mostly correct today; "Full sequence…" opens an inline wizard, which is fine.

## Accessibility

- **Tabs:** `<nav>` buttons lack `role="tablist"`/`tab`/`tabpanel`, `aria-selected` and `aria-controls`, and arrow-key navigation. Add them. The active state is shown by colour plus a 3-px underline, which is OK.
- **Focus visibility:** the browser default outline shows (`1600_09_night_keyboard_focus.png`), but nothing custom is defined. Add `:focus-visible{outline:3px solid var(--accent);outline-offset:2px}` and make sure the night theme defines `--accent`.
- **Keyboard shortcuts:** there are none, though they are valuable over remote desktop, where mouse precision is poor. Suggested set:
  - `Space` = Measure / I've adjusted
  - `R` = Recentre
  - `N` = Night
  - `A` = Audio
  - `G` = Glance view
  - `1`–`5` = tabs

  Document them in Help. The `kbd` style already exists but is unused.
- **Live regions:** the toast, `#verdict` and `#advice` change without announcement. Add `role="status" aria-live="polite"` to the toast and the advice, and `aria-live="off"` to `#frameInfo`, which updates every frame and would be too noisy.
- **Contrast (day theme):**
  - muted on panel is 5.9:1, which is fine
  - borders (`--line` on `--panel`) are 1.36:1, so card and button edges are near-invisible; raise `--line` to about `#3a4360`
  - the 11-px canvas captions ("This frame: 7.7 % · arrow ×8", the drift "not enough data yet") are too small; use at least 14 px at canvas resolution
- **Colour-only signalling:**
  - The level (bad / ok / good) is colour plus verdict text, which is acceptable.
  - Overlay legends are colour-only: cyan disc, orange shadow, lime/green rings in the daytime view. Vary line style too (solid disc, dashed shadow, arrowhead) and name the style in the legend.
  - Calibration steps use ✓/▶/• plus colour, which is good.
- **Labels:**
  - The `#daySource`, `#replaySpeed` and `#histFilter` selects have no `<label>` or `aria-label`.
  - The file inputs are triggered by inline `onclick`, which is fine. The hidden inputs inside `<label class="muted">` create a nested-interactive pattern; remove the label wrapper.
- **Targets:** most are ≥ 44 px. The demo bolt buttons are 38 px (`.bolts button{min-height:38px}`); raise them to 44. At 390 px, three-line wrapped tab labels make for uneven targets.
- **Motion and sound:** proximity beeps are on by default once Audio is on. Fine, because Audio is opt-in.

---

## Prioritised top-10 changes

| # | Change | Fixes | Effort |
|---|---|---|---|
| 1 | Replace the multiply overlay with a real red token theme, plus canvas palettes and a brightness cap, applied before first paint | C1, night section | M |
| 2 | Stop demo mode writing `cal`, `history`, `drift` and `dayRef` to storage; add a `src` tag to history entries and a persistent DEMO banner | C2 | S |
| 3 | Instruction block: 96-px bolt tile, 64-px fraction and rotation glyph, % reduced to 48 px, plus a segmented level meter | H1, distance | S–M |
| 4 | Restructure the Collimate right column: "do now" tier, the rest as collapsed `<details>` with summaries, demo bolts under the instruction | H2 | M |
| 5 | Single-row header (icon toggles, short labels), sticky wizard actions, collapsed step list | H4, responsive | S |
| 6 | Keyboard shortcuts (Space = Measure / I've adjusted, R, N, A, G, 1–5) and ARIA tabs | A11y, remote desktop | S |
| 7 | Reorder and rename the tabs (Setup → Calibrate → Collimate → Field), add the session stepper, put the recentre widget wherever there's a live donut | H3, IA | M–L |
| 8 | First-run panel with browser-aware connect choice and placeholder canvases; hide empty charts | H6, onboarding | M |
| 9 | Data freshness: "last frame N s ago" in the status pill, stale greying on metric cards, persistent connection-loss state, `aria-live` toasts in the corner | H5, M6, L1 | M |
| 10 | Button system cleanup: one primary per card, a `danger` variant, real disabled styling with reasons, switches for toggles, neutral bolt-label colours, mobile `nav{overflow-x:auto}` | M1, M2, M7, responsive | S–M |
