# Newtonian Collimation Assistant

A browser-based collimation assistant for fast Newtonians (built around a Sky-Watcher Quattro 150P + ToupTek ATR585M), working alongside NINA.

* **Collimate** - live defocused-star analysis with bolt-by-bolt instructions, a ± uncertainty that adapts to the seeing, a pinched-optics/astigmatism check, spoken guidance and proximity beeps
* **NINA integration** (Advanced API plugin) - trigger exposures, fetch frames without a folder (works in Firefox), defocus/refocus with optional autofocus, and recentre the star by nudging the mount
* **Replay** - run saved FITS frames back through the app
* **Calibrate bolts** - learns how each primary bolt moves the shadow, with a live view and star-position map for recentring
* **Field check** - focused-field coma centre (final collimation polish), tilt plate guidance, spacing diagnosis
* **Daytime: focuser view** - secondary and primary checks from a focuser camera, against a saved known-good reference
* **History** - every settled reading, check and calibration, with CSV/JSON export
* **Backup & diagnostics** - export/restore everything the app stores; save a diagnostic bundle (recent frames as FITS + readings) for troubleshooting

Designed for night use at the scope: a true red night theme, a big bolt/turn/direction instruction readable from the back of the tube, a full-screen glance view, spoken guidance, and keyboard shortcuts (Space, R, G, N, A, 1–7) for remote-desktop sessions. Demo mode never touches your saved data.

Everything runs locally in the browser; nothing is uploaded.

**Live app:** https://dan-01.github.io/newt-collimator/, or download [`Collimation-Assistant.html`](Collimation-Assistant.html) and open it directly. The single file is the most reliable option for NINA control.

## Use
Open the page in Microsoft Edge or Google Chrome. Firefox works too, using *Connect via NINA API* instead of folder watching. To install it as an app, choose *Install* (the icon in the address bar, or the menu: *Apps → Install this site as an app*).
It works offline once installed.

## Hosting on GitHub Pages
1. Create a repository (e.g. `newt-collimator`) and upload these files to its root.
2. *Settings → Pages → Build and deployment*: Source **Deploy from a branch**, branch **main**, folder **/ (root)**.
3. The app appears at `https://<user>.github.io/newt-collimator/`.

## NINA control from the hosted version
NINA's Advanced API runs on `http://localhost:1888`. Recent Chrome/Edge versions ask for permission before a website can talk to devices on your local network; allow it when prompted. If it's blocked, use the downloaded single-file version (open the HTML file directly) for NINA control.

## Development
Source is in [`source/`](source): `core.js` (analysis), `app.js` + `day.js` + `extras.js` + `focuser.js` + `mount.js` (UI), and `template.html`. Run `python3 source/build.py` to write `source/dist/`, then copy its files to the repo root to publish.
Tests: `bash source/test/run_all.sh` builds the app, generates synthetic test data and runs every suite (analysis core in Node, plus Playwright UI tests against mock NINA servers). The same script runs on GitHub Actions for every push; the workflow also checks that the published files at the repo root match the source.
