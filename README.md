# Newtonian Collimation Assistant

A browser-based collimation assistant for fast Newtonians, built around a Sky-Watcher Quattro 150P + 0.86x coma corrector and a ToupTek ATR585M, working alongside [N.I.N.A.](https://nighttime-imaging.eu/)

**Use it:** https://dan-01.github.io/newt-collimator/ (Edge or Chrome; installable, works offline)
or download [`Collimation-Assistant.html`](Collimation-Assistant.html) and open it directly. The single file is the most reliable option for NINA control.

## Features
- **Collimate**: live defocused-star analysis of frames NINA saves, with bolt-by-bolt instructions after a one-time calibration, spoken guidance and proximity beeps
- **NINA control**: triggers exposures through the NINA *Advanced API* plugin
- **Lock-screw check**: measures before and after tightening the locks
- **Drift**: collimation versus altitude and temperature, from FITS headers
- **Field check**: star size and elongation map, tilt and spacing diagnosis, focused-field coma-centre collimation, tilt-plate guidance
- **Daytime: focuser view**: secondary and primary checks from a focuser camera, against a saved known-good reference
- **History**: every settled reading, check and calibration, with CSV/JSON export
- Rotation-aware calibrations, red night mode, demo/simulation modes

Everything runs locally in the browser; nothing is uploaded.

## Development
Source is in [`source/`](source). `python3 source/build.py` writes `source/dist/` (the single file plus the web-app files). Copy those to the repo root to publish.
Tests: `node source/test/run.js` (analysis core); the Playwright UI tests in `source/test/` need synthetic FITS files generated locally.
