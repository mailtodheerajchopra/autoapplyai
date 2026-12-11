"""Package the loadable extension for a GitHub release / Chrome Web Store.

Usage: npm run extension:zip  →  public/applymatica-extension-v<version>.zip
The zip is served from the site itself (Vite copies public/ into dist), so the
landing page can offer a one-click download before the Web Store listing exists.
Only runtime files are included (manifest, popup, css, js bundles, icons);
TypeScript sources and the icon generator stay in the repo.
"""
import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT = ROOT / "extension"
OUT_DIR = ROOT / "public"
OUT_DIR.mkdir(exist_ok=True)

manifest = json.loads((EXT / "manifest.json").read_text(encoding="utf-8"))
versioned = OUT_DIR / f"applymatica-extension-v{manifest['version']}.zip"
stable = OUT_DIR / "applymatica-extension.zip"

INCLUDE = [
    "manifest.json",
    "popup.html",
    "popup.css",
    "js/background.js",
    "js/content.js",
    "js/popup.js",
    "js/bridge.js",
    "icons/icon16.png",
    "icons/icon32.png",
    "icons/icon48.png",
    "icons/icon128.png",
]

missing = [rel for rel in INCLUDE if not (EXT / rel).exists()]
if missing:
    raise SystemExit(f"Missing extension files (run npm run extension:build first): {missing}")

with zipfile.ZipFile(versioned, "w", zipfile.ZIP_DEFLATED) as zf:
    for rel in INCLUDE:
        zf.write(EXT / rel, rel)

# Stable alias: the landing page links this name, so version bumps never break
# the download button. Keep the versioned file for GitHub release assets.
stable.write_bytes(versioned.read_bytes())

print(f"wrote {versioned} ({versioned.stat().st_size / 1024:.1f} KB)")
print(f"wrote {stable}")
