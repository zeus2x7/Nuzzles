"""Render the bat once (no card, no animation) and export app + tray icons."""
import pathlib, io
from playwright.sync_api import sync_playwright
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
CSS = """
*{animation:none!important;transition:none!important}
body{padding:0} .card{background:none!important;border:0!important;box-shadow:none!important}
.card::before,header,.text,footer,#grip,.badge,.prop{display:none!important}
main{padding:0} .bat-wrap{width:100%;height:100%;max-width:none;max-height:none}
"""
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    page = b.new_page(viewport={"width": 600, "height": 510}, device_scale_factor=2)
    page.add_init_script("window.bat={onUpdate(){},ready(){}};")
    page.goto((ROOT / "app/renderer/pet.html").as_uri())
    page.add_style_tag(content=CSS)
    page.evaluate("document.body.className='s-working'")
    png = page.locator("#bat").screenshot(omit_background=True)
    b.close()

im = Image.open(io.BytesIO(png)).convert("RGBA")
im = im.crop(im.getbbox())
side = max(im.size) + 8
sq = Image.new("RGBA", (side, side), (0, 0, 0, 0))
sq.alpha_composite(im, ((side - im.width) // 2, (side - im.height) // 2))
for size, name in [(512, "icon.png"), (32, "tray.png"), (64, "tray@2x.png")]:
    sq.resize((size, size), Image.LANCZOS).save(ASSETS / name)
# macOS template: black silhouette, alpha only
alpha = sq.getchannel("A")
tmpl = Image.new("RGBA", sq.size, (0, 0, 0, 0)); tmpl.putalpha(alpha)
for size, name in [(16, "trayTemplate.png"), (32, "trayTemplate@2x.png")]:
    tmpl.resize((size, size), Image.LANCZOS).save(ASSETS / name)
print(sorted(f.name for f in ASSETS.iterdir()))
