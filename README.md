# SimBrain

A node-based numeric brain simulator. You build a graph of simple units, then tick it at a fixed step. Descended from the interpreter in CindyGame-zp, minus the classifier for now.

```ts
import { Brain, BrainBuilder, ops, prev } from "./src/index.ts"

const b = new BrainBuilder()
const exposure = b.sensor("outfit.exposure")
const roomPrivacy = b.sensor("room.privacy")

b.group("outfit", () => {
  const breach = ops.over(b, exposure, 30)                      // unnamed unit: outfit/#0
  b.actuator("unease", { inputs: [breach], memory: 0.9 })       // named interface: outfit/unease
})

const brain = new Brain(b.build())
brain.set("outfit.exposure", 70)   // held until set again
brain.pulse("room.privacy", 100)   // this tick only
brain.tick()
brain.read("outfit/unease")        // 40
brain.actuators()                  // { "outfit/unease": 40 }
```

## Model

- **Values** are 0..100 (`uni`) or -100..100 (`bi`), clamped on write. A node's polarity is its range.
- **A unit** is `combine(weighted inputs) + bias`, then an activation, then an optional memory (leak), then a clamp.
  - Combiners: `sum`, `mean`, `product` (`a*b/100`, a gate), `extreme` (largest magnitude).
  - Activations: `linear`, `rectify`, `fold`, `step`, `sigmoid`.
  - Memory: `integrate` (`retain * prev + x`) or `peak` (decaying echo).
- **Time** is a fixed tick. The consumer sets sensors, calls `tick()`, reads actuators. `retainFromHalfLife` converts seconds to a per-tick retain.
- **Recurrence** uses `prev(node)`: a delayed edge reading the value from the end of the previous tick. Same-tick connections must be acyclic; the builder reports a cycle by path.
- **Names**: sensors and actuators must be named. Any unit may be named (a probe). Everything else is anonymous.
- **Groups** are a strict tree set by creation flow (`b.group(name, fn)`). A node's path is its group path plus its name, or `#n` (nth unnamed node in that group). Groups have no runtime behaviour. A macro is a function that opens a group and creates units.
- **Definitions are plain data** (`BrainDef`, JSON-safe). `build()` validates and also returns warnings: `constant`, `may-clip`, `unobserved`, `ungrounded`.

## Brain language

Brains can also be written as text (`simbrain/lang`, documented in `docs/language.md`):

```
sensor touch, bond = 50
excess = rise(touch - 0.7*prev(trust) - 0.3*bond)
trust: 0.98*prev(trust) + 0.02*bond - 0.04*excess | init 50
out unease = excess | mem 0.9
```

`compileBrain(text)` returns the same `BrainDef` the builder does; `checkBrain(text)` reports errors and warnings with line numbers. The demo has a live editor for it.

## Live view

`simbrain/viz` draws a running brain on a canvas: a spring-and-repulsion layout with jelly dynamics, sensors pinned to the left and actuators to the right, nodes coloured by activation (neutral at 0, warm positive, cool negative). It is separate from the core, which stays DOM-free.

```ts
import { BrainView } from "./src/viz/index.ts"

const view = new BrainView(canvas, def)   // def is the BrainDef the Brain runs
view.start()
// after each brain.tick():
view.setFrame(brain.frame())
```

- Arrowhead edges excite, flat-bar edges inhibit, dotted edges are delayed (`prev`). An edge is coloured by the signal it carries (weight x source value).
- Groups are drawn as halos; sibling groups are pushed apart. A named unit has an outer ring; a unit with memory has a small dotted loop.
- Nodes bob when their value jumps. Drag a node (it follows on a spring), drag the background to pan, scroll to zoom, double-click to refit. `onHover` gives tooltip data.
- `npm run demo` bundles the example brains (a picker and an editable source beside the view) with sensor sliders, a tick scrubber and an event script into `dist/demo.html` (needs esbuild).

## Layout

| File | Role |
| --- | --- |
| `src/types.ts` | The data model |
| `src/analysis.ts` | Validation, evaluation order, range and reachability warnings |
| `src/runtime.ts` | Compiles a definition and evaluates one tick |
| `src/builder.ts` | `BrainBuilder`, groups, `prev` |
| `src/ops.ts` | Node-making helpers: `over`, `under`, `invert`, `gate`, `blend`, `extreme`, `rise`, `fall`, `delta`, `leak` |
| `src/brain.ts` | `Brain`: set, pulse, tick, read, actuators, snapshot, frame, reset |
| `src/lang/` | The brain language: parser and compiler onto `BrainBuilder` |
| `src/viz/layout.ts` | Force layout (Barnes-Hut repulsion, springs, group cohesion, soft pins) |
| `src/viz/render.ts` | `BrainView`: canvas renderer and pointer interaction |
| `src/viz/colors.ts` | Activation colour scale (OKLab, dark-surface palette) |
| `demo/` | Demo page with a source editor; `demo/examples/` holds the example brains (`.brain`) and their sensor scripts; `scripts/build-demo.mjs` bundles it |

## Development

```
npm run typecheck
npm test        # node:test, TypeScript run directly by Node >= 22.18
```
