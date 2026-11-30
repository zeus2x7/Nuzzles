# How much do the pets cost?

Short answer: the hooks cost almost nothing. What you pay for is the widget:
about **250 MB of memory to start**, plus **50–85 MB per pet**. On a machine
without a GPU, each pet that is moving also uses about **10–15% of one CPU core**.
Pets that are hidden, or that are holding still with **Calm pets** turned on,
cost almost no CPU.

All numbers below were measured on one test machine; **your numbers will be
different** (see [What changes on your machine](#what-changes-on-your-machine)).
To measure your own, run [`test/perf.py`](test/perf.py).

## The two parts

| Part | What runs | When |
|---|---|---|
| **Hook** (`nuzzles-hook.js`) | A short Node process per hook event, then it exits | Only while a session is doing something |
| **Widget** (Electron app) | One app with a main process, a GPU process, a utility process, and **one renderer process per pet** | All the time |

### Hook: per event

| | Measured |
|---|---|
| CPU time per event | ~30 ms (bare `node` startup alone is ~19 ms of that) |
| Wall time per event | ~30 ms, and it runs `async`, so the agent never waits for it (only `SessionEnd` is synchronous, 3 s cap) |
| Peak memory | ~39 MB, freed when the process exits a moment later |
| Disk | one atomic write of a ~1 KB state file per event; the file is deleted when the session ends |
| A 50 MB transcript (title lookup) | no extra cost: only the first and last 256 KB are read |
| Network | none (with the SSH relay: one small local POST per event) |

The same applies to Codex sessions (median 28 ms CPU per event).

**How many events?** Roughly 2 per turn (prompt and stop) plus 2 per tool call
(before and after), plus one per approval prompt or helper agent. A turn with 20
tool calls is about 45 events, so **about 1.3 s of CPU spread across the whole
turn**. That is small next to the agent itself and its tools (tests, builds…).

**Scaling:** linear in events and independent per session. Parallel sessions run
their hooks in parallel, and each session locks only its own state file, so
sessions don't wait on each other.

### Widget: per pet

Measured with every pet in the same state, CPU summed over the whole app
(100% = one full core), memory as PSS (shared memory split fairly between
processes, so it adds up honestly):

| Pets on screen | CPU (default) | CPU (Calm pets) | Memory (default) | Memory (Calm pets) |
|---|---|---|---|---|
| 0 | 0.1% | 0.2% | 253 MB | 254 MB |
| 1 working | 14.8% | 0.5% | 361 MB | 314 MB |
| 2 working | 24.6% | | 431 MB | |
| 5 working | 55.3% | 2.0% | 645 MB | 407 MB |
| 10 working | 104.1% | 3.6% | 1,019 MB | 519 MB |
| 20 working | 180% ⚠️ | | 1,875 MB | |
| 10 idle (asleep) | 63.4% | | 758 MB | |
| 10 working, mini | 83.9% | | 738 MB | |
| 10 working, hidden | **0.7%** | | 666 MB | |

⚠️ The test machine has only 2 cores, so at 20 pets the CPU number is close to
its limit (200%) and understates the real demand.

Per pet, by default, that works out to:

- **CPU:** about 10–11% of a core while working or waiting on you (24 fps), about
  6% while asleep or done (12 fps), about 8% as a mini pet, and about 0% when
  hidden. With Calm pets on, about 0.3% (it only moves when it needs you).
- **Memory:** about 50–85 MB per pet on top of the ~250 MB base. Each pet is its
  own Chromium renderer process, which is where most of this goes. Moving pets
  use more than still or hidden ones (animation buffers). Hiding a pet doesn't
  free its process; closing the session or **Clear finished and idle pets** does.
- **Polling:** the app checks the sessions folder every 300 ms (one directory
  listing plus a `stat` per file). That's the 0.1% with no pets, and it stays
  negligible even with hundreds of files.

**Scaling:** both CPU and memory grow **linearly with the number of pets you can
see moving**. Hidden pets add memory but no CPU; calm pets add a little memory
and almost no CPU.

## What changes on your machine

- **A GPU should help a lot, but I couldn't measure it.** The test machine has
  no GPU, so Chromium drew every frame on the CPU, which is the worst case. On a
  desktop with working GPU acceleration, most of the drawing moves to the GPU and
  the CPU per moving pet should be well below these figures. How much lower
  depends on your driver and on whether Chromium enables GPU compositing for it;
  run `test/perf.py` to find out.
- **Faster cores** make every frame cheaper. The test machine was a 2-core Intel
  Xeon VM at 2.1 GHz.
- **Memory is less hardware-dependent:** expect the ~250 MB base and roughly
  50–85 MB per pet on any machine.

## Keeping it light with many sessions

| Do this | Effect (from the table) |
|---|---|
| Right-click → **Calm pets** | 10 pets: 104% → 3.6% CPU, 1,019 → 519 MB. They still pulse and squeak when they need you |
| Hide pets (**×**, or Ctrl+Alt+B for all) | Hidden pets stop animating completely (0.7% for 10) and pop back when they need you |
| Collapse to mini (**–**) | ~20% less CPU per pet, ~30% less memory |
| Lower `fps` in `config.json` (default 24) | CPU per moving pet scales roughly with fps; 15 fps is still smooth enough for most |
| **Clear finished and idle pets** | Frees each pet's renderer process (~50–85 MB each) |
| `ignore` and *Show scripted runs* off (default) | Sessions you don't care about never get a pet |

## Light theme and opacity

Neither costs anything measurable. With 10 working pets (default settings
otherwise), the whole app used:

| Look | CPU |
|---|---|
| Dark theme, fully solid | 103.1% |
| Light theme, fully solid | 107.9% |
| Dark theme, 60% opacity | 106.6% |

Those differences are within the few percent that runs vary by anyway (the same
10-pet test gave 104.1% in the table above). Opacity is a CSS property on each
card, and both themes draw the same shapes, only in different colours.

On GNOME-family desktops (Ubuntu, Pop!_OS, Budgie…), following the system theme
keeps one small `gsettings monitor` process running so the pets switch the
moment you do. It used about 6 MB of memory and no measurable CPU while idle.
On other desktops the app asks Electron instead, and no extra process runs.

Measure it yourself with `python3 test/perf.py light`, `dark` or `faded` (60%).

## What was fixed to get here

The first version let every animation redraw at the screen's full refresh rate
(60+ fps) all the time, even for hidden pets. Measured the same way on the same
machine:

| | Before | After |
|---|---|---|
| 1 working pet | 23.2% | 14.8% |
| 5 working pets | 103.7% | 55.3% |
| 10 working pets | 189.7% (machine maxed out) | 104.1% |
| 10 hidden pets | 188.5% | 0.7% |
| 10 mini pets | 168.4% | 83.9% |
| 1 pet waiting on you (glowing outline), single-page test | 41.2% | 18.5% |

What changed:

1. **Frame rate cap.** The renderer pauses its CSS animations and steps them
   itself: 24 fps while working or waiting on you, 12 fps for the slow sleepy
   moves (configurable with `fps`).
2. **Hidden pets stop completely** instead of drawing frames nobody sees.
3. **Cheaper attention glow.** The pulsing outline used to animate `box-shadow`,
   which repaints the whole card every frame. Now the glow is drawn once on its
   own layer and only its opacity changes.
4. **Calm pets** (optional): a pet holds still in its rest pose unless it needs
   you.

Things that didn't help, for the record: removing the per-session colour filter
(no measurable change), giving the pet its own compositing layer (no change), and
limiting Chromium's renderer process count to share processes between pets
(Electron still started one per window, so memory didn't change).

## How this was measured

- `test/perf.py` starts the real app on an X display with a temporary config
  folder, creates fake sessions through the real hook, waits for the windows to
  settle, then samples the app's whole process tree for 10 seconds: CPU time via
  `/proc` (psutil), memory as PSS. `python3 test/perf.py calm` repeats it with
  Calm pets on; `light`, `dark` and `faded` try the themes and 60% opacity.
- The hook numbers are the median of 20–40 runs of `node hook/nuzzles-hook.js` with a
  typical event on stdin.
- Test machine: Linux VM, 2 vCPUs (Intel Xeon @ 2.1 GHz), no GPU, Xvfb display,
  Electron 45 (from `package.json`), Node 22. Numbers vary by a few percent
  between runs.
