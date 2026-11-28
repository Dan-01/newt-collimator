import hashlib
"""Inline core.js and app.js into a single self-contained HTML file."""
from pathlib import Path

root = Path(__file__).parent
html = (root / "src/template.html").read_text()
html = html.replace("/*__CORE__*/", (root / "src/core.js").read_text())
app = (root / "src/app.js").read_text().replace("/*__DAY__*/", (root / "src/day.js").read_text()).replace("/*__EXTRAS__*/", (root / "src/extras.js").read_text() + "\n" + (root / "src/focuser.js").read_text() + "\n" + (root / "src/mount.js").read_text() + "\n" + (root / "src/ux.js").read_text() + "\n" + (root / "src/maint.js").read_text())
html = html.replace("/*__APP__*/", app)
import datetime as _dt
_ver = _dt.date.today().strftime("%Y.%m.%d") + "+" + hashlib.sha1(html.encode()).hexdigest()[:7]
html = html.replace("__APP_VERSION__", _ver)
out = root / "dist/Collimation-Assistant.html"
out.parent.mkdir(exist_ok=True)
out.write_text(html)
print(out, len(html) // 1024, "KB", "version", _ver)

# ---- installable web-app version (for GitHub Pages / any https host)
import hashlib, json, shutil
site = root / "dist/site"; site.mkdir(parents=True, exist_ok=True)
(site / "index.html").write_text(html)
ver = hashlib.sha1(html.encode()).hexdigest()[:10]
for f in ("manifest.webmanifest", "icon-192.png", "icon-512.png", "README.md"):
    shutil.copy(root / "site" / f, site / f)
(site / "sw.js").write_text((root / "site/sw.js").read_text().replace("__VERSION__", ver))
print(site, "version", ver)
