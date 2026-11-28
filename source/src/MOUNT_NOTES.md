# Mount recentring module: integration notes

Keeps the defocused star centred by nudging the mount through NINA's Advanced API. It uses no plate solving, so it works on a donut.

## Files
- `src/mount.js`: code block for the app's IIFE. Defines `initMount()` and `window.Mount`, which the tests use.
- `src/mount.html`: two snippets separated by marker comments: the **card** (Calibrate bolts tab, after the "Live view" card) and the **settings rows** (dlgSettings, before the Cancel/Save row).
- `test/mount_mock.py`: HTTP and websocket NINA stand-in with a simulated mount. Args: `honour_stop|ignore_stop start_dx start_dy port`.
- `test/mount_test.py`: Playwright end-to-end test. It builds its own temporary copy of the app, uses port 18888, and stubs any other `initX()` calls.

## Integrating into build.py and the template
1. In `src/app.js`, put `/*__MOUNT__*/` after `/*__EXTRAS__*/` (or append to the extras replacement as `focuser.js` is), and add `initMount();` to the init line after `initExtras();`.
2. In `build.py`, replace `/*__MOUNT__*/` with `src/mount.js`.
3. In `src/template.html`:
   - Insert the card snippet immediately before `<div class="card" style="margin-top:16px">\n      <h2>Label your primary bolts</h2>`.
   - Insert the settings snippet before `<div class="row" style="justify-content:flex-end"><button id="btnSetCancel">`.

`test/mount_test.py` shows exactly these insertions.

## Dependencies on in-scope names
`S`, `store`, `$`, `toast`, `mean`, `logHistory`, `rotatedJ`, `currentRotation`, `Core.headerInfo`. It reads `S.last.res.outer`, `S.last.img`, `S.frames`, `S.collector` and `S.fieldLive`. It doesn't touch `X.nina` or the HTTP helpers.

## Settings keys
mount.js seeds the defaults itself and persists them itself, so `app.js`'s `setMap`/`DEFAULTS` need no changes.

| key | default | meaning |
|---|---|---|
| `mountRate` | 0.02 | rate sent during a calibration nudge (NINA axis-rate units) |
| `mountMaxRate` | 0.1 | hard cap on any rate sent |
| `mountPulseMs` | 1000 | fixed nudge length; only the rate varies |
| `mountSettleMs` | 2500 | wait after a nudge before measuring (covers the server's 2 s auto-stop) |
| `mountFrames` | 2 | new frames to wait for after settling (the first may be smeared) |

## API evidence
- Websocket server `ws://localhost:1888/v2` ([websocket docs](https://bump.sh/christian-photo/doc/advanced-api-websockets.md)). The Mount channel has *Move mount axis* (PUBLISH) and *Subscribe to mount axis move events*.
- **PUBLISH `/mount`** ([operation](https://bump.sh/christian-photo/doc/advanced-api-websockets/operation/operation-publish-mount)):
  - Payload example: `{"direction": "east", "rate": 42.0}`.
  - `direction` must be one of east, west, north or south.
  - `rate` is a double with no documented units.
  - The command must be resent about every second. The server stops the axis itself if no command arrives for 2 s.
  - The module therefore connects to `ws://<host>:<port>/v2/mount`.
- HTTP `GET /equipment/mount/slew` takes `ra`/`dec` in **degrees**, plus `waitForResult`, `center`, `rotate` and `rotationAngle` ([operation](https://bump.sh/christian-photo/doc/advanced-api/operation/operation-get-equipment-mount-slew.md)). I didn't use it: a relative slew would need the current coordinates from `/equipment/mount/info`, and that page couldn't be retrieved, so its field names and units are unconfirmed.
- No HTTP pulse-guide endpoint was found.

## How it works
- **Nudge.** The module resends `{direction, rate}` every 400 ms for `mountPulseMs`, then sends `rate: 0`. ASCOM treats rate 0 as stop. If the plugin ignores it, the server's 2 s auto-stop applies instead. The timing is fixed and only the rate varies, so displacement stays proportional to rate in both cases. The test checks this with the mock in both `honour_stop` and `ignore_stop` modes.
- **Calibration.** The module nudges east, measures, nudges west back; then north and south. Each measurement settles, then averages 2 frames after waiting for fresh ones. This gives a 2×2 matrix J of pixels per rate unit. It is stored as `calMount` along with the camera rotation and pier side.
  - It aborts if a nudge moves the star less than 3 px (raise the rate) or more than 30 % of the frame diagonal (lower the rate).
  - It aborts if the matrix is singular.
- **Recentre.** It solves J·u = (centre − star) and caps each step at 25 % of the diagonal and at `mountMaxRate`. RA and Dec are pulsed in turn, then it re-measures. Up to 3 iterations, stopping once within 5 % (10 % is accepted as "centred").
  - J is rotated with the shared `rotatedJ()` when the camera angle changes.
  - J is negated when the FITS `PIERSIDE` differs from calibration (meridian flip).
- **Auto-recentre.** Off on every page load and enabled only by an explicit, confirmed click. It checks once a second and recentres when the star is more than 10 % off-centre. Cooldown is 10 s. It never acts while `S.collector` is set (a calibration measurement is collecting), in focused-field live mode, or before mount calibration.
- **Safety.** There's a Stop button that aborts and turns auto off. Any error stops the operation and turns auto off. Nudges are small and capped, and the module never slews.

## Test results (`python3 test/mount_test.py`)
All 10 checks pass, in both stop modes:
- calibration
- manual recentre from (180, −120) px: final offset under 5 % of the frame
- auto-recentre doesn't move while a collector is active
- auto-recentre from (−160, 110) px: final offset under 4 %
- the Stop button aborts
- no page errors

## Limitations
- **Untested against real NINA and a real mount.** The `rate` units are undocumented, and `0.02` is a guess that calibration will flag as too small or too large. The real websocket path might differ from `/v2/mount`; the module reports a clear connection error if so.
- **Unconfirmed explicit stop.** It isn't documented whether `rate: 0` stops the axis. Without it, each nudge overruns by up to 2 s, which calibration absorbs.
- **Pier-side flip assumption.** The flip handling assumes NINA writes `PIERSIDE` to the FITS header. Otherwise, recalibrate after a meridian flip.
- **Backlash.** Mounts with large Dec backlash may need the 3 iterations; the status suggests recalibrating if it can't converge.
