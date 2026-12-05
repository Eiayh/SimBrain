import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"
import { Brain, DefinitionError } from "../src/index.ts"
import { BrainSourceError, checkBrain, compileBrain } from "../src/lang/index.ts"
import { SCRIPT, SCRIPT_LENGTH, buildScene } from "../demo/scene.ts"

const run = (source: string, sets: Record<string, number>, ticks = 1) => {
  const brain = new Brain(compileBrain(source))
  for (const [path, value] of Object.entries(sets)) brain.set(path, value)
  brain.tick(ticks)
  return brain
}
const firstError = (source: string) => {
  const result = checkBrain(source)
  assert.ok(!result.def, "expected a compile error")
  return result.errors[0]
}

describe("brain language: units", () => {
  it("sums weighted inputs plus a constant, and clamps", () => {
    const brain = run("sensor a, b\nout y = 0.5*a - b/2 + 10", { a: 80, b: 20 })
    assert.equal(brain.read("y"), 40)
  })

  it("flattens parentheses and supports multi-line continuation", () => {
    const brain = run("sensor a, b\nout y = 2*(a + b)\n  - 10", { a: 10, b: 15 })
    assert.equal(brain.read("y"), 40)
    assert.equal(brain.def.nodes.length, 3)
  })

  it("matches the old operations", () => {
    const brain = run(
      `sensor x, by
       out over = over(x, 30)
       out under = under(x, 30)
       out invert = invert(x)
       out gate = gate(x, by)`,
      { x: 70, by: 50 },
    )
    assert.deepEqual(brain.actuators(), { over: 40, under: 0, invert: 30, gate: 35 })
  })

  it("applies modifiers: polarity, memory, activation, combiner", () => {
    const brain = run("sensor x = 0\nout acc = x | mem 0.5\nout s = x | step 50\nout m = x + x | mean\nout p = x - 200 | bi", { x: 60 }, 2)
    assert.equal(brain.read("acc"), 90) // 60, then 0.5*60 + 60
    assert.equal(brain.read("s"), 100)
    assert.equal(brain.read("m"), 60)
    assert.equal(brain.read("p"), -100)
  })

  it("reads delta and prev", () => {
    const brain = new Brain(compileBrain("sensor x\nout up = rise(delta(x))\nout late = prev(x)"))
    brain.set("x", 40)
    brain.tick()
    assert.equal(brain.read("up"), 40)
    assert.equal(brain.read("late"), 0)
    brain.tick()
    assert.equal(brain.read("up"), 0)
    assert.equal(brain.read("late"), 40)
  })

  it("allows forward references and self recurrence through prev", () => {
    const brain = run("sensor s\nlater = s\nout y = a + 0\na = later\nacc: prev(acc) + s | init 10", { s: 5 })
    assert.equal(brain.read("y"), 5)
    assert.equal(brain.read("acc"), 15)
  })
})

describe("brain language: groups and names", () => {
  it("scopes paths by group and resolves names inward-out, qualified, and by unique bare name", () => {
    const def = compileBrain(`sensor s
      group a { x = s
                inner: x }
      group b { x = 2*s
                y: x + a/x
                z: inner }
      out o = b/y`)
    const paths = def.nodes.map((n) => n.path)
    assert.ok(paths.includes("a/inner") && paths.includes("b/y") && paths.includes("o"))
    const brain = new Brain(def)
    brain.set("s", 10)
    brain.tick()
    assert.equal(brain.read("b/y"), 30)
    assert.equal(brain.read("b/z"), 10)
  })

  it("reports an ambiguous bare name", () => {
    const e = firstError("sensor s\ngroup a { x = s }\ngroup b { x = s }\nout o = x")
    assert.match(e.message, /several groups/)
    assert.equal(e.line, 4)
  })
})

describe("brain language: errors", () => {
  it("locates syntax errors", () => {
    const e = firstError("sensor a\nout y = a +\nout z = a")
    assert.equal(e.line, 3)
    const e2 = firstError("sensor a\nout y = a * a")
    assert.match(e2.message, /gate/)
    assert.equal(e2.line, 2)
  })

  it("reports every semantic problem with its line", () => {
    const result = checkBrain("sensor a\nout y = a + missing\nout z = nope(a)\nq = a\nq = a")
    assert.deepEqual(result.errors.map((e) => e.line), [2, 3, 5])
  })

  it("maps a same-tick cycle to a line, and delaying one edge fixes it", () => {
    const e = firstError("sensor a\nx = y + a\ny = x\nout o = y")
    assert.match(e.message, /cycle/)
    assert.ok(e.line > 0)
    assert.ok(checkBrain("sensor a\nx = prev(y) + a\ny = x\nout o = y").def)
  })

  it("throws a BrainSourceError, which is a DefinitionError", () => {
    assert.throws(() => compileBrain("out y ="), (e) => e instanceof BrainSourceError && e instanceof DefinitionError)
  })

  it("rejects bad modifiers and ranges", () => {
    assert.match(firstError("sensor a\nout y = a | mem 1").message, /retain/)
    assert.match(firstError("sensor a\nout y = a | wobble").message, /Unknown modifier/)
    assert.match(firstError("sensor a = 150").message, /range/)
  })

  it("locates warnings", () => {
    const result = checkBrain("sensor a\nout y = 2*a")
    assert.equal(result.warnings[0]?.line, 2)
  })
})

describe("the demo brain in both front ends", () => {
  it("behaves identically over the demo script", () => {
    const text = readFileSync(new URL("../demo/examples/touch-reactions.brain", import.meta.url), "utf8")
    const a = new Brain(compileBrain(text))
    const b = new Brain(buildScene())
    const probes = ["comfort/trust", "startle/startle", "mood/valence", "mood/arousal"]
    for (let t = 0; t < SCRIPT_LENGTH * 2; t++) {
      const k = t % SCRIPT_LENGTH
      for (const e of SCRIPT) {
        const v = e.at === k ? e.value : (e.at + e.ticks) % SCRIPT_LENGTH === k ? 0 : undefined
        if (v === undefined) continue
        a.set(e.path, v)
        b.set(e.path, v)
      }
      a.tick()
      b.tick()
      for (const [path, value] of Object.entries(b.actuators())) assert.ok(Math.abs(a.read(path) - value) < 1e-9, `${path} at tick ${t}`)
      for (const path of probes) assert.ok(Math.abs(a.read(path) - b.read(path)) < 1e-9, `${path} at tick ${t}`)
    }
  })
})
