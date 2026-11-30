"""Render every state and every pet headlessly (mocked Electron bridge).

    python3 test/preview.py docs/   ->  docs/preview.png (every state)
                                        docs/pets.png    (every pet)
                                        docs/themes.png  (dark, light, opacity)
                                        docs/hero.gif    (animated)
"""
import sys, time, pathlib, tempfile
from playwright.sync_api import sync_playwright
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent.parent
HTML = (ROOT / "app" / "renderer" / "pet.html").as_uri()
OUT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/bat-preview")
OUT.mkdir(parents=True, exist_ok=True)
SHOTS = pathlib.Path(tempfile.mkdtemp(prefix="bat-shots-"))  # per-state frames, not kept
now = int(time.time() * 1000)

# (file name, state overrides)
STATES = [
  ("working",    dict(status="working", title="Add dark mode to settings", detail="Running: npm test -- --watch=false", prompt="make the toggle remember the choice", project="zsh", branch="feature/dark-mode", session_id="7f3a91c2")),
  ("question",   dict(status="question", title="Theme toggle design", detail="Follow the OS theme, or add a manual toggle?", prompt="add dark mode to the settings page", project="zsh", branch="main", session_id="b81d0e44")),
  ("plan",       dict(status="plan", title="billing-refactor", title_source="custom", detail="Split the monolith's billing module into its own service", prompt="plan the billing refactor", project="api-server", permission_mode="plan", session_id="0c55e7aa")),
  ("permission", dict(status="permission", title="Release v2.3", detail="Bash: git push origin feature/dark-mode", prompt="ship it", project="zsh", branch="feature/dark-mode", session_id="e2c4410b")),
  ("done",       dict(status="done", title="Add dark mode to settings", detail="Dark mode now follows the OS setting; 42 tests pass.", prompt="add dark mode to the settings page", project="shop-frontend", permission_mode="acceptEdits", session_id="5a6b7c8d")),
  ("idle",       dict(status="idle", title="", detail="", prompt="", project="notes", session_id="91aa02ff")),
  ("error",      dict(status="error", title="Summarize nightly logs", error_kind="auth", detail="Please run /login · API key expired", prompt="summarize the logs", project="data-pipeline", session_id="33dd44ee")),
  ("limit",      dict(status="limit", title="Generate test fixtures", detail="Usage limit reached, resets at 3:00 pm", prompt="generate fixtures", project="data-pipeline", session_id="12121212")),
  ("compacting", dict(status="compacting", title="Router refactor", detail="Squishing old memories to make room", prompt="now the nested routes", project="api-server", session_id="abcdef01")),
  ("helpers",    dict(status="working", title="Dead code audit", detail="Helper › Searching for \"TODO\"", prompt="audit the codebase for dead code", project="api-server", subagents=3, session_id="feedbeef")),
  ("struggling", dict(status="working", title="Fix flaky login tests", detail="Running: pytest tests/test_auth.py", prompt="try again with the fixture", project="api-server", branch="fix/login", fail_streak=4, session_id="0badf00d")),
  ("remote",     dict(status="working", title="Tune learning rate", detail="Running: python train.py --epochs 40", prompt="tune the learning rate", project="trainer", remote=True, host="gpu-box", step_since=now - 260000, session_id="c0ffee99")),
]
MOCK = """
window.__cb = null;
window.bat = { onUpdate: cb => window.__cb = cb, ready(){}, dragStart(){}, dragEnd(){}, resizeStart(){}, resizeEnd(){}, toggleMini(){}, hide(){}, contextMenu(){}, opacityStep(){} };
"""

def payload(overrides, mini=False, initial=True, colors=True, theme="dark", opacity=1):
    ov = dict(overrides)
    pet = ov.pop("pet", "bat")
    st = {"session_id": "a1b2c3d4", "project": "demo", "cwd": "/home/you/" + ov.get("project", "demo"),
          "permission_mode": "default", "status_since": now - 134000, "updated": now, **ov}
    return {"state": st, "pet": pet, "mini": mini, "initial": initial,
            "config": {"sound": False, "batColors": colors, "theme": theme, "opacity": opacity, "solidOnHover": True, "solidWhenNeeded": False}}

def shoot(page, overrides, mini, w, h, name, t_ms):
    page.set_viewport_size({"width": w, "height": h})
    page.evaluate("p => window.__cb(p)", payload(overrides, mini))
    page.wait_for_timeout(t_ms)
    path = SHOTS / f"{name}.png"
    page.screenshot(path=str(path), omit_background=True)
    return path

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--force-device-scale-factor=2"])
    page = browser.new_page(device_scale_factor=2)
    page.add_init_script(MOCK)
    page.goto(HTML)
    page.wait_for_function("window.__cb !== null")
    full, mini = [], []
    for name, ov in STATES:
        full.append(shoot(page, ov, False, 300, 156, f"full-{name}", 1300))
        mini.append(shoot(page, ov, True, 84, 84, f"mini-{name}", 300))
    browser.close()

cols, pad = 4, 28
fw, fh = Image.open(full[0]).size
mw, mh = Image.open(mini[0]).size
rows = (len(full) + cols - 1) // cols
W = pad + cols * (fw + pad)
H = pad + rows * (fh + pad) + mh + pad
sheet = Image.new("RGBA", (W, H))
for y in range(H):  # soft gradient "wallpaper"
    c = int(58 + 40 * y / H)
    sheet.paste((c, c + 8, c + 34, 255), (0, y, W, y + 1))
for i, f in enumerate(full):
    sheet.alpha_composite(Image.open(f).convert("RGBA"), (pad + (i % cols) * (fw + pad), pad + (i // cols) * (fh + pad)))
step = (W - pad) // len(mini)
for i, f in enumerate(mini):
    sheet.alpha_composite(Image.open(f).convert("RGBA"), (pad + i * step, pad + rows * (fh + pad)))
sheet.convert("RGB").save(OUT / "preview.png", optimize=True)
print("saved", OUT / "preview.png", sheet.size)


# --------------------------------------------------------------- pets.png --
# One column per pet, one row per mood. Claude Code and Codex each get their
# own pet (right-click › "Claude Code pet" / "Codex pet").
PETS = [
  ("bat",   dict(title="Add dark mode to settings", session_id="7f3a91c2")),
  ("owl",   dict(title="Fix flaky login tests", agent="codex", session_id="0c1d2e3f")),
  ("cat",   dict(title="Router refactor", session_id="abcdef01")),
  ("ghost", dict(title="Dead code audit", session_id="feedbeef")),
  ("puppy", dict(title="Write release notes", session_id="5a6b7c8d")),
]
MOODS = [
  dict(status="working", detail="Running: npm test", prompt="run the tests"),
  dict(status="question", detail="Follow the OS theme, or add a toggle?", prompt=""),
  dict(status="done", detail="All 42 tests pass.", prompt=""),
  dict(status="idle", detail="", prompt=""),
]
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    page = browser.new_page(device_scale_factor=1.5, viewport={"width": 300, "height": 156})
    page.add_init_script(MOCK)
    page.goto(HTML)
    page.wait_for_function("window.__cb !== null")
    grid = []
    for mood in MOODS:
        for pet, ov in PETS:
            page.evaluate("p => window.__cb(p)", payload({"project": "zsh", "pet": pet, **ov, **mood}, colors=False))
            page.wait_for_timeout(450)
            path = SHOTS / f"pet-{pet}-{mood['status']}.png"
            page.screenshot(path=str(path), omit_background=True)
            grid.append(path)
    browser.close()
cols, pad = len(PETS), 22
fw, fh = Image.open(grid[0]).size
W, H = pad + cols * (fw + pad), pad + len(MOODS) * (fh + pad)
sheet = Image.new("RGBA", (W, H))
for y in range(H):
    c = int(58 + 40 * y / H)
    sheet.paste((c, c + 8, c + 34, 255), (0, y, W, y + 1))
for i, f in enumerate(grid):
    sheet.alpha_composite(Image.open(f).convert("RGBA"), (pad + (i % cols) * (fw + pad), pad + (i // cols) * (fh + pad)))
sheet.convert("RGB").save(OUT / "pets.png", optimize=True)
print("saved", OUT / "pets.png", sheet.size)


# -------------------------------------------------------------- themes.png --
# Left: the dark theme on a dark desktop. Right: the light theme on a light
# desktop. Bottom: the same pet at 100%, 70% and 40% opacity over a busy
# wallpaper, so you can see what the Opacity menu does.
THEME_PETS = [
  dict(pet="bat", status="question", project="zsh", title="Add dark mode to settings", detail="Follow the OS theme, or add a manual toggle?", prompt="", branch="main", session_id="b81d0e44"),
  dict(pet="puppy", status="done", project="zsh", title="Write release notes", detail="Release notes for v2.3 are in CHANGELOG.md.", prompt="", session_id="5a6b7c8d"),
  dict(pet="ghost", status="working", project="api-server", title="Dead code audit", detail="Helper › Searching for \"TODO\"", prompt="", subagents=2, session_id="feedbeef"),
]
def theme_shots(page, theme, opacity=1, items=THEME_PETS):
    out = []
    for ov in items:
        page.evaluate("p => window.__cb(p)", payload(ov, colors=False, theme=theme, opacity=opacity))
        page.wait_for_timeout(500)
        path = SHOTS / f"theme-{theme}-{opacity}-{ov['pet']}.png"
        page.screenshot(path=str(path), omit_background=True)
        out.append(path)
    return out
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    page = browser.new_page(device_scale_factor=1.5, viewport={"width": 300, "height": 156})
    page.add_init_script(MOCK)
    page.goto(HTML)
    page.wait_for_function("window.__cb !== null")
    dark_shots = theme_shots(page, "dark")
    light_shots = theme_shots(page, "light")
    fade = THEME_PETS[1]
    fade_shots = [theme_shots(page, "dark", o, [fade])[0] for o in (1, 0.7, 0.4)]
    browser.close()
fw, fh = Image.open(dark_shots[0]).size
pad = 24
W = max(2 * (fw + 2 * pad), 3 * fw + 4 * pad)
half = W // 2
H = pad + len(THEME_PETS) * (fh + pad)
sheet = Image.new("RGBA", (W, H + fh + 3 * pad + 24))
for y in range(H):  # dark desktop on the left, light desktop on the right
    c = int(58 + 40 * y / H)
    sheet.paste((c, c + 8, c + 34, 255), (0, y, half, y + 1))
    l = int(236 - 18 * y / H)
    sheet.paste((l, l + 2, min(255, l + 12), 255), (half, y, W, y + 1))
for i, f in enumerate(dark_shots):
    sheet.alpha_composite(Image.open(f).convert("RGBA"), ((half - fw) // 2, pad + i * (fh + pad)))
for i, f in enumerate(light_shots):
    sheet.alpha_composite(Image.open(f).convert("RGBA"), (half + (half - fw) // 2, pad + i * (fh + pad)))
# a checkered "busy wallpaper" under the opacity row, captioned 100% / 70% / 40%
y0 = H
for y in range(y0, sheet.height):
    for x in range(0, W, 40):
        shade = (90, 160, 210, 255) if ((x // 40) + ((y - y0) // 40)) % 2 else (235, 190, 90, 255)
        sheet.paste(shade, (x, y, min(W, x + 40), y + 1))
from PIL import ImageDraw, ImageFont
draw = ImageDraw.Draw(sheet)
try:
    font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 22)
except OSError:
    font = ImageFont.load_default()
step = (W - 3 * fw) // 4
for i, (f, label) in enumerate(zip(fade_shots, ("100%", "70%", "40%"))):
    x = step + i * (fw + step)
    sheet.alpha_composite(Image.open(f).convert("RGBA"), (x, y0 + pad))
    tw = draw.textlength(label, font=font)
    cx, cy = x + fw // 2, y0 + pad + fh + pad // 2 + 4
    draw.rounded_rectangle((cx - tw / 2 - 12, cy - 15, cx + tw / 2 + 12, cy + 15), radius=15, fill=(27, 23, 52, 235))
    draw.text((cx - tw / 2, cy - 13), label, font=font, fill=(239, 234, 255, 255))
sheet.convert("RGB").save(OUT / "themes.png", optimize=True)
print("saved", OUT / "themes.png", sheet.size)


# ---------------------------------------------------------------- hero GIF --
# Four bats side by side, animated. Every CSS animation is paused and stepped
# to exact times, and each looping one is nudged to a whole number of cycles
# per loop, so the GIF loops without a jump.
# Six sessions, four of them in the same "zsh" folder: the session names are
# what tell them apart. Claude Code gets the bat, Codex the owl, and the rest
# show off the other pets.
HERO = [
  dict(pet="bat", status="question", project="zsh", title="Add dark mode to settings", detail="Follow the OS theme, or add a manual toggle?", prompt="", branch="main", session_id="b81d0e44"),
  dict(pet="owl", agent="codex", status="permission", project="zsh", title="Fix flaky login tests", detail="Bash: pytest -x tests/test_auth.py", prompt="", session_id="0c1d2e3f"),
  dict(pet="puppy", status="done", project="zsh", title="Write release notes", detail="Release notes for v2.3 are in CHANGELOG.md.", prompt="", permission_mode="acceptEdits", session_id="5a6b7c8d"),
  dict(pet="cat", status="working", project="api-server", title="Dead code audit", detail="Helper › Searching for \"TODO\"", prompt="", subagents=3, session_id="feedbeef"),
  dict(pet="ghost", status="plan", project="zsh", title="Router refactor", detail="Move the nested routes into their own module", prompt="", permission_mode="plan", session_id="abcdef01"),
  dict(pet="bat", status="idle", project="notes", title="", detail="", prompt="", session_id="91aa02ff"),
]
COLS = 3
LOOP_MS, FRAMES, SCALE = 3600, 45, 1.25
SET_FRAME = """([t, L]) => {
  if (typeof pacer !== 'undefined' && pacer) { clearInterval(pacer); pacer = null; } // we step frames ourselves
  for (const a of document.getAnimations()) {
    const ct = a.effect.getComputedTiming();
    if (a.__c0 === undefined) { a.pause(); a.__c0 = a.currentTime || 0; }
    if (ct.iterations === Infinity) {
      const d = ct.duration || 1, k = Math.max(1, Math.round(L / d));
      a.currentTime = a.__c0 + (t / L) * k * d;
    } else {
      a.currentTime = ct.endTime;
    }
  }
}"""
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    pages = []
    for ov in HERO:
        pg = browser.new_page(device_scale_factor=SCALE, viewport={"width": 300, "height": 156})
        pg.add_init_script(MOCK)
        pg.goto(HTML)
        pg.wait_for_function("window.__cb !== null")
        pg.evaluate("p => window.__cb(p)", payload(ov, initial=False))
        pages.append(pg)
    for pg in pages: pg.wait_for_timeout(1400)
    import io
    cw, ch = int(300 * SCALE), int(156 * SCALE)
    gap = int(18 * SCALE)
    rows = (len(HERO) + COLS - 1) // COLS
    W, H = gap + COLS * (cw + gap), gap + rows * (ch + gap)
    wall = Image.new("RGBA", (W, H))
    for y in range(H):
        c = int(58 + 40 * y / H)
        wall.paste((c, c + 8, c + 34, 255), (0, y, W, y + 1))
    frames = []
    for i in range(FRAMES):
        t = LOOP_MS * i / FRAMES
        fr = wall.copy()
        for j, pg in enumerate(pages):
            pg.evaluate(SET_FRAME, [t, LOOP_MS])
            png = Image.open(io.BytesIO(pg.screenshot(omit_background=True))).convert("RGBA")
            fr.alpha_composite(png, (gap + (j % COLS) * (cw + gap), gap + (j // COLS) * (ch + gap)))
        frames.append(fr.convert("RGB"))
    browser.close()
import shutil, subprocess, tempfile
gif_path = OUT / "hero.gif"
if shutil.which("ffmpeg"):
    # ordered (bayer) dithering is identical from frame to frame, so the GIF
    # only stores what actually moves: several times smaller than Floyd-Steinberg
    with tempfile.TemporaryDirectory() as tmp:
        for i, f in enumerate(frames):
            f.save(f"{tmp}/f{i:03d}.png")
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-framerate", str(1000 * FRAMES / LOOP_MS), "-i", f"{tmp}/f%03d.png",
                        "-vf", "split[a][b];[a]palettegen=max_colors=160:stats_mode=full[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle",
                        "-loop", "0", str(gif_path)], check=True)
else:
    pal = frames[len(frames) // 2].quantize(colors=160, method=Image.Quantize.MEDIANCUT)
    gif = [f.quantize(palette=pal, dither=Image.Dither.NONE) for f in frames]
    gif[0].save(gif_path, save_all=True, append_images=gif[1:], duration=int(LOOP_MS / FRAMES), loop=0, optimize=True)
print("saved", gif_path, (W, H), f"{gif_path.stat().st_size / 1e6:.1f} MB")
