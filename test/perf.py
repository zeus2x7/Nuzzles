"""Measure the widget's CPU and memory with 0-20 pets (see PERFORMANCE.md).

Runs the real app on an X display (DISPLAY, default :99, e.g. `Xvfb :99 -screen 0 1920x1080x24 &`),
feeds it fake sessions through the real hook, and samples the whole process tree.

    python3 test/perf.py            # default settings, the full table
    python3 test/perf.py calm       # with "Calm pets" on          (1, 5, 10 pets)
    python3 test/perf.py dark       # dark theme, fully solid       (1, 5, 10 pets)
    python3 test/perf.py light      # light theme                   (1, 5, 10 pets)
    python3 test/perf.py faded      # dark theme at 60% opacity     (1, 5, 10 pets)

Needs: psutil, python-xlib. Doesn't touch your real ~/.claude (uses a temp folder).
"""
import os, sys, json, time, shutil, subprocess, tempfile, psutil
from Xlib import display, X, XK
from Xlib.ext import xtest
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TMP = tempfile.mkdtemp(prefix="nuzzles-perf-")
B = os.path.join(TMP, "bats"); XDG = os.path.join(TMP, "xdg")
shutil.rmtree(B, ignore_errors=True); shutil.rmtree(XDG, ignore_errors=True)
MODE = sys.argv[1] if len(sys.argv) > 1 else "default"
os.makedirs(B, exist_ok=True)
MODES = {"default": {}, "calm": {"calmPets": True}, "dark": {"theme": "dark"},
         "light": {"theme": "light"}, "faded": {"theme": "dark", "opacity": 0.6}}
json.dump(MODES[MODE], open(os.path.join(B, "config.json"), "w"))
DISPLAY = os.environ.get("DISPLAY") or ":99"
env = dict(os.environ, DISPLAY=DISPLAY, NUZZLES_DIR=B, XDG_CONFIG_HOME=XDG, CLAUDE_CODE_ENTRYPOINT="cli")
d = display.Display(DISPLAY); NET = d.intern_atom("_NET_WM_NAME"); UTF8 = d.intern_atom("UTF8_STRING")

def wins():
    out = {}
    def walk(w):
        try:
            for c in w.query_tree().children:
                p = c.get_full_property(NET, UTF8); name = p.value.decode() if p else None
                if name and name.startswith("Nuzzles —") and c.get_attributes().map_state == 2:
                    g = c.get_geometry(); out[name] = (g.x, g.y, g.width, g.height)
                walk(c)
        except Exception: pass
    walk(d.screen().root); return out

def hook(ev):
    subprocess.run(["node", "hook/nuzzles-hook.js"], cwd=ROOT, env=env, input=json.dumps(ev).encode(), check=True)

def tree(root):
    try: return [root] + root.children(recursive=True)
    except psutil.NoSuchProcess: return []

def sample(root, secs=10):
    procs = tree(root)
    def cpu():
        t = 0
        for p in procs:
            try: c = p.cpu_times(); t += c.user + c.system + c.children_user + c.children_system
            except psutil.NoSuchProcess: pass
        return t
    c0, t0 = cpu(), time.time(); time.sleep(secs); c1, t1 = cpu(), time.time()
    pss = rss = 0; kinds = {}; russ = []
    for p in procs:
        try:
            m = p.memory_full_info(); pss += m.pss; rss += m.rss
            if "--type=renderer" in " ".join(p.cmdline()): russ.append(m.uss)
            cmd = " ".join(p.cmdline()); k = "renderer" if "--type=renderer" in cmd else "gpu" if "--type=gpu" in cmd else "utility" if "--type=utility" in cmd else "zygote" if "--type=zygote" in cmd else "launcher" if "start.js" in cmd else "main"
            kinds[k] = kinds.get(k, 0) + 1
        except psutil.NoSuchProcess: pass
    return dict(cpu_pct=round(100 * (c1 - c0) / (t1 - t0), 1), pss_mb=round(pss / 2**20), rss_mb=round(rss / 2**20),
                renderer_uss_mb=round(sum(russ) / len(russ) / 2**20, 1) if russ else 0, procs=kinds)

RUN = [0]
def start_session(i, status):
    sid = f"perf-{RUN[0]}-{i}"; cwd = f"/home/you/projects/zsh"
    hook({"session_id": sid, "cwd": cwd, "hook_event_name": "SessionStart", "source": "startup"})
    if status == "working":
        hook({"session_id": sid, "cwd": cwd, "hook_event_name": "UserPromptSubmit", "prompt": f"task {i}"})
        hook({"session_id": sid, "cwd": cwd, "hook_event_name": "PreToolUse", "tool_name": "Bash", "tool_input": {"command": "npm test"}})

def end_all(n):
    for i in range(n): hook({"session_id": f"perf-{RUN[0]}-{i}", "cwd": "/x", "hook_event_name": "SessionEnd", "reason": "other"})
    RUN[0] += 1

def click(x, y):
    xtest.fake_input(d, X.MotionNotify, x=x, y=y); d.sync(); time.sleep(.15)
    xtest.fake_input(d, X.ButtonPress, 1); xtest.fake_input(d, X.ButtonRelease, 1); d.sync(); time.sleep(.25)

def hotkey():
    ks = [d.keysym_to_keycode(XK.string_to_keysym(k)) for k in ("Control_L", "Alt_L", "b")]
    for k in ks: xtest.fake_input(d, X.KeyPress, k)
    for k in reversed(ks): xtest.fake_input(d, X.KeyRelease, k)
    d.sync()

xtest.fake_input(d, X.MotionNotify, x=2, y=2); d.sync()  # keep the mouse off the pets (hover makes them solid)
app = subprocess.Popen(["node", "bin/start.js", "--no-sandbox"], cwd=ROOT, env=env, stdout=open(os.path.join(TMP, "app.log"), "w"), stderr=subprocess.STDOUT)
root = psutil.Process(app.pid)
def stop():
    for p in tree(root)[::-1]:
        try: p.kill()
        except psutil.NoSuchProcess: pass
for _ in range(60):
    try:
        if "remoteToken" in json.load(open(os.path.join(B, "config.json"))): break
    except Exception: pass
    time.sleep(0.5)
time.sleep(3)
results = []
def run(label, n, status, extra=None):
    for i in range(n): start_session(i, status)
    time.sleep(6)
    if extra: extra()
    time.sleep(3)
    r = sample(root); r.update(label=label, sessions=n); results.append(r)
    print(f"{label:34} CPU {r['cpu_pct']:6.1f}% of a core   memory (PSS) {r['pss_mb']:5} MB", flush=True)

run("no sessions", 0, "working")
NS = (1, 2, 5, 10, 20) if MODE == "default" else (1, 5, 10)
for n in NS:
    run(f"{n} working", n, "working"); end_all(n); time.sleep(4)
if MODE != "default":
    json.dump(results, open(os.path.join(TMP, f"perf-{MODE}.json"), "w"), indent=1)
    print("raw results:", os.path.join(TMP, f"perf-{MODE}.json"))
    stop(); sys.exit()
run("10 idle", 10, "idle"); end_all(10); time.sleep(4)
def mini_all():
    for (x, y, w, h) in wins().values(): click(x + 258, y + 17)
run("10 working, mini", 10, "working", mini_all); end_all(10); time.sleep(4)
run("10 working, hidden (Ctrl+Alt+B)", 10, "working", hotkey); hotkey(); end_all(10); time.sleep(3)
json.dump(results, open(os.path.join(TMP, f"perf-{MODE}.json"), "w"), indent=1)
stop()
print("raw results:", os.path.join(TMP, f"perf-{MODE}.json"))
