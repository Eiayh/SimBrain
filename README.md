# SimBrain

A node-based numeric brain simulator. You build a graph of simple units, then tick it at a fixed step. Descended from the interpreter in CindyGame-zp, minus the classifier for now.

```ts
import { Brain, BrainBuilder, ops, prev } from "./src/index.ts"

const b = new BrainBuilder()
const exposure = b.sensor("outfit.exposure")
const roomPrivacy = b.sensor("room.privacy")

b.group("outfit", () => {
  const breach = ops.over(b, exposure, 30)
  b.actuator("unease", { inputs: [breach], memory: 0.9 })
})

const brain = new Brain(b.build())
brain.set("outfit.exposure", 70)
brain.pulse("room.privacy", 100)
brain.tick()
brain.read("outfit/unease")
```

## Model

- **Values** are 0..100 (`uni`) or -100..100 (`bi`), clamped on write. A node's polarity is its range.
- **A unit** is `combine(weighted inputs) + bias`, then an activation, then an optional memory (leak), then a clamp.
  - Combiners: `sum`, `mean`, `product`, `extreme`.
  - Activations: `linear`, `rectify`, `fold`, `step`, `sigmoid`.
  - Memory: `integrate`, `peak`.
- **Time** is a fixed tick. The consumer sets sensors, calls `tick()`, reads actuators.
- **Recurrence** uses `prev(node)` for delayed reads.
- **Names**: sensors and actuators must be named. Any unit may be named (a probe).
- **Groups** scope paths and debug views; they have no runtime behaviour.
- **Definitions** are plain data (`BrainDef`); `build()` validates and returns warnings.

## Brain language

Brains can be written as text (`simbrain/lang`, documented in `docs/language.md`):

```
sensor touch, bond = 50
excess = rise(touch - 0.7*prev(trust) - 0.3*bond)
trust: 0.98*prev(trust) + 0.02*bond - 0.04*excess | init 50
out unease = excess | mem 0.9
```

## Ahead-of-time compiled brains

Build a `.brain` source file into a `.cbrain` file during your application build:

```sh
npm run build:brain -- path/to/brain.brain
# writes path/to/brain.cbrain
```

At distribution runtime, load the compiled file directly. This skips language parsing, definition analysis and runtime compilation:

```ts
import { Brain, readCompiledBrain } from "simbrain"

const brain = Brain.fromCompiled(readCompiledBrain("./brain.cbrain"))
brain.set("sensor", 50)
brain.tick()
```

The `.cbrain` container has an 8-byte magic signature, a 16-bit format version, a 32-bit payload length and a compact JSON payload. The payload stores node runtime metadata, cell allocation, initial values, prelude copies, instructions, path lookup and actuator IDs. It does not store a graph definition or running state. The decoder rejects unsupported versions and malformed containers.

## Live view

`simbrain/viz` draws a running brain on a canvas and is separate from the DOM-free core.

## Development

```sh
npm run typecheck
npm test
npm run build:brain -- demo/scene.brain
```
