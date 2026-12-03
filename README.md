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

## Layout

| File | Role |
| --- | --- |
| `src/types.ts` | The data model |
| `src/analysis.ts` | Validation, evaluation order, range and reachability warnings |
| `src/runtime.ts` | Compiles a definition and evaluates one tick |
| `src/builder.ts` | `BrainBuilder`, groups, `prev` |
| `src/ops.ts` | Node-making helpers: `over`, `under`, `invert`, `gate`, `blend`, `extreme`, `rise`, `fall`, `delta`, `leak` |
| `src/brain.ts` | `Brain`: set, pulse, tick, read, actuators, snapshot, reset |

## Development

```
npm run typecheck
npm test        # node:test, TypeScript run directly by Node >= 22.18
```
