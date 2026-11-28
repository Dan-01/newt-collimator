# Focuser module – integration notes

New files: `src/focuser.js`, `src/focuser.html`, `test/focuser_mock.py`, `test/focuser_test.py` (15/15 passing).

## Integration (4 small edits to existing files)

1. **build.py**: inline the module after extras:
   ```python
   .replace("/*__EXTRAS__*/", (root / "src/extras.js").read_text() + "\n" + (root / "src/focuser.js").read_text())
   ```
   (or add a `/*__FOCUSER__*/` placeholder directly after `/*__EXTRAS__*/` in app.js and replace it with focuser.js.)
2. **app.js init line**: change `initExtras();` to `initExtras(); initFocuser();`.
3. **template.html, Collimate tab**: insert the card from `focuser.html` (first block) directly before
   `<div class="card" style="margin-top:16px">\n        <h2>Lock-screw check</h2>` (i.e. right after the NINA control card).
4. **template.html, Settings dialog**: insert the second block of `focuser.html` before the
   `<div class="row" style="justify-content:flex-end"><button id="btnSetCancel">` row.

### Settings (add to `DEFAULTS` and `setMap` in app.js)
| key | default | setMap id | notes |
|---|---|---|---|
| `defocusSteps` | `300` | `setDefocusSteps` | focuser steps from focus to the star-test donut |
| `defocusDir` | `1` | `setDefocusDir` | `1` outward (+), `-1` inward. **Must be allowed to be negative** in the settings save handler (add it next to `rotSign`) |
| `targetDonutR` | `40` | `setDonutR` | target donut radius in px; "good" range is ±10 px |
| `refocusAF` | `0` | `setRefocusAF` | `1` = run NINA autofocus after returning to focus. **Must be allowed to be 0** (add next to `voice`/`beeps`) |

The module also reads these with fallbacks (`fset(key, default)`), so it works even before they are added.

### Globals used
`S, X, $, store, toast, ninaURL, ninaTest, handleFrame` (indirectly via frames), `mean`, `logHistory`, `makeWizard`, `announce`, `Core`. Exposes `initFocuser()` and state `S.focus` (`pos`, `focusPos`, `ratio` = steps per px of donut radius). Persists `focusPos` and `focusStepsPerPx` in localStorage.

## Advanced API evidence (plugin v2, base `http://<host>:1888/v2/api`)
| Purpose | Endpoint | Params | Source |
|---|---|---|---|
| Absolute move | `GET /equipment/focuser/move` | `position` (integer, required); returns `"Move started"` | https://bump.sh/christian-photo/doc/advanced-api/operation/operation-get-equipment-focuser-move |
| Position / state | `GET /equipment/focuser/info` | none; `Response` has `Position`, `IsMoving`, `IsSettling`, `Connected`, `Temperature`, `StepSize`, `Name`, `DisplayName`… | https://bump.sh/christian-photo/doc/advanced-api/operation/operation-get-equipment-focuser-info |
| Autofocus | `GET /equipment/focuser/auto-focus` | `cancel` (boolean) to cancel; returns `"Autofocus started"`, 409 if no focuser | https://bump.sh/christian-photo/doc/advanced-api/operation/operation-get-equipment-focuser-auto-focus |
| Last AF result | `GET /equipment/focuser/last-af` | none; `Response` has `Timestamp`, `CalculatedFocusPoint`, `Duration`… | https://bump.sh/christian-photo/doc/advanced-api/operation/operation-get-equipment-focuser-last-af |

## Behaviour
- **Defocus**: reads the position, remembers it as focus (unless already defocused from a remembered focus), then moves `focus + dir × defocusSteps` and waits until `IsMoving`/`IsSettling` are false.
- **Donut-size suggestion**: each new frame, steps-per-pixel = |position − focus| / donut radius (smoothed). If the radius is outside target ±10 px, it suggests `target × ratio` steps; "Apply" moves there and saves it as `defocusSteps`.
- **Return to focus**: moves back to the remembered position; if `refocusAF = 1` it starts NINA autofocus and waits (up to 15 min) for `last-af.Timestamp` to change, then remembers the new position as focus.
- **Full sequence wizard**: Defocus → check/adjust donut → user collimates until the averaged offset is < 2 % (the step refuses until it is) → Refocus (+AF) → switches the Field check tab to Live.
- Needs readable API replies (`X.nina.mode === "cors"`); otherwise it explains that the plugin's CORS/access-control option is needed.

## Limitations / uncertainties
- The docs don't define an explicit "autofocus finished" flag; completion is inferred from a new `last-af.Timestamp`. If NINA keeps the timestamp format identical between runs this still works; if the AF fails, the wait times out after 15 min.
- Whether the real plugin sends CORS headers by default is unconfirmed (same caveat as frame fetching).
- Donut radius ∝ defocus distance is an approximation (true for a pure geometric donut; seeing and backlash add error). Backlash isn't compensated beyond NINA's own focuser settings.
- Tested only against `test/focuser_mock.py`, not a real focuser.
