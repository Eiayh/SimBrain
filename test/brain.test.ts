import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { Brain, BrainBuilder, DefinitionError, ops, prev, retainFromHalfLife, type BrainDef } from "../src/index.ts"

const approx = (actual: number, expected: number, epsilon = 1e-5) =>
  assert.ok(Math.abs(actual - expected) <= epsilon, `expected ${actual} to be within ${epsilon} of ${expected}`)

describe("units and ranges", () => {
  it("rectifies, inverts and gates like the old operations", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    const by = b.sensor("by")
    b.actuator("over", { inputs: [ops.over(b, x, 30)] })
    b.actuator("under", { inputs: [ops.under(b, x, 30)] })
    b.actuator("invert", { inputs: [ops.invert(b, x)] })
    b.actuator("gate", { inputs: [ops.gate(b, x, by)] })

    const brain = new Brain(b.build())
    brain.set("x", 70)
    brain.set("by", 50)
    brain.tick()
    assert.deepEqual(brain.actuators(), { over: 40, under: 0, invert: 30, gate: 35 })

    brain.set("x", 10)
    brain.tick()
    assert.deepEqual(brain.actuators(), { over: 0, under: 20, invert: 90, gate: 5 })
  })

  it("clamps unipolar outputs to 0..100 and bipolar outputs to -100..100", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x", { polarity: "bi" })
    b.actuator("uni", { inputs: [[x, 2]] })
    b.actuator("bi", { inputs: [[x, 2]], polarity: "bi" })

    const brain = new Brain(b.build())
    brain.set("x", 80)
    brain.tick()
    assert.equal(brain.read("uni"), 100)
    assert.equal(brain.read("bi"), 100)
    brain.set("x", -80)
    brain.tick()
    assert.equal(brain.read("uni"), 0)
    assert.equal(brain.read("bi"), -100)
  })

  it("lets negative weights inhibit", () => {
    const b = new BrainBuilder()
    const drive = b.sensor("drive")
    const brake = b.sensor("brake")
    b.actuator("net", { inputs: [drive, [brake, -1]], polarity: "bi" })

    const brain = new Brain(b.build())
    brain.set("drive", 30)
    brain.set("brake", 80)
    brain.tick()
    assert.equal(brain.read("net"), -50)
  })

  it("supports the other combiners", () => {
    const b = new BrainBuilder()
    const a = b.sensor("a", { polarity: "bi" })
    const c = b.sensor("c", { polarity: "bi" })
    b.actuator("mean", { inputs: [a, c], combine: "mean", polarity: "bi" })
    b.actuator("extreme", { inputs: [a, c], combine: "extreme", polarity: "bi" })

    const brain = new Brain(b.build())
    brain.set("a", 20)
    brain.set("c", -60)
    brain.tick()
    assert.equal(brain.read("mean"), -20)
    assert.equal(brain.read("extreme"), -60)
  })

  it("shapes with step, sigmoid and fold activations", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x", { polarity: "bi" })
    b.actuator("step", { inputs: [x], activation: { kind: "step", threshold: 10 } })
    b.actuator("stepBi", { inputs: [x], activation: { kind: "step", threshold: 10 }, polarity: "bi" })
    b.actuator("sigmoid", { inputs: [x], activation: { kind: "sigmoid", midpoint: 0, steepness: 0.1 } })
    b.actuator("fold", { inputs: [x], activation: "fold" })

    const brain = new Brain(b.build())
    brain.set("x", -40)
    brain.tick()
    assert.equal(brain.read("step"), 0)
    assert.equal(brain.read("stepBi"), -100)
    assert.ok(brain.read("sigmoid") < 5)
    assert.equal(brain.read("fold"), 40)
    brain.set("x", 0)
    brain.tick()
    approx(brain.read("sigmoid"), 50)
    brain.set("x", 40)
    brain.tick()
    assert.equal(brain.read("step"), 100)
    assert.ok(brain.read("sigmoid") > 95)
  })
})

describe("time: delayed edges and memory", () => {
  it("evaluates in dependency order, not creation order", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    const late = b.unit() // created first, but reads a unit created after it
    const early = b.unit({ inputs: [x], bias: 10 })
    b.connect(late, [early, 2])
    b.actuator("out", { inputs: [late] })

    const brain = new Brain(b.build())
    brain.set("x", 5)
    brain.tick()
    assert.equal(brain.read("out"), 30)
  })

  it("reads delayed edges from the previous tick", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    b.actuator("lag", { inputs: [prev(x)] })
    b.actuator("change", { inputs: [ops.delta(b, x)], polarity: "bi" })

    const brain = new Brain(b.build())
    brain.set("x", 30)
    brain.tick()
    assert.equal(brain.read("lag"), 0) // prev(x) was the initial 0
    assert.equal(brain.read("change"), 30)
    brain.tick()
    assert.equal(brain.read("lag"), 30)
    assert.equal(brain.read("change"), 0)
    brain.set("x", 10)
    brain.tick()
    assert.equal(brain.read("change"), -20)
  })

  it("allows recurrence through a delayed edge", () => {
    // Two units that excite themselves through each other: a latch that holds after the sensor is released.
    const b = new BrainBuilder()
    const trigger = b.sensor("trigger")
    const a = b.unit({ inputs: [trigger] })
    const c = b.unit({ inputs: [[a, 1]] })
    b.connect(a, [prev(c), 1])
    b.actuator("latch", { inputs: [c] })

    const brain = new Brain(b.build())
    brain.pulse("trigger", 40)
    brain.tick()
    assert.equal(brain.read("latch"), 40)
    brain.tick()
    assert.equal(brain.read("latch"), 40)
    brain.tick(3)
    assert.equal(brain.read("latch"), 40)
  })

  it("integrates with a leak", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    b.actuator("level", { inputs: [x], memory: 0.5 })

    const brain = new Brain(b.build())
    brain.pulse("x", 80)
    brain.tick()
    assert.equal(brain.read("level"), 80)
    brain.tick()
    assert.equal(brain.read("level"), 40)
    brain.pulse("x", 30)
    brain.tick()
    assert.equal(brain.read("level"), 50)
  })

  it("keeps a decaying peak, which a stronger value overrides but a weaker one does not add to", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    b.actuator("echo", { inputs: [x], memory: { retain: 0.5, mode: "peak" } })

    const brain = new Brain(b.build())
    brain.pulse("x", 60)
    brain.tick()
    assert.equal(brain.read("echo"), 60)
    brain.pulse("x", 10)
    brain.tick()
    assert.equal(brain.read("echo"), 30) // 0.5 * 60 beats 10
    brain.tick()
    assert.equal(brain.read("echo"), 15)
    brain.pulse("x", 50)
    brain.tick()
    assert.equal(brain.read("echo"), 50)
  })

  it("starts a leaky unit from its initial value", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    b.actuator("trust", { inputs: [x], memory: 0.9, initial: 50 })
    const brain = new Brain(b.build())
    assert.equal(brain.read("trust"), 50)
    brain.tick()
    approx(brain.read("trust"), 45)
  })

  it("converts a half-life to a per-tick retain", () => {
    approx(retainFromHalfLife(2, 2), 0.5)
    approx(retainFromHalfLife(1, 0.1) ** 10, 0.5)
  })
})

describe("groups and paths", () => {
  it("assigns membership by creation flow, in a strict tree", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    const inner = b.group("outfit", () => {
      const first = b.unit({ inputs: [x] })
      const probe = b.unit({ inputs: [first], name: "exposure" })
      const deeper = b.group("breach", () => b.unit({ inputs: [probe] }))
      const second = b.unit({ inputs: [probe] }) // back in "outfit" after the nested group
      return { first, probe, deeper, second }
    })
    const top = b.unit({ inputs: [inner.second] })

    assert.equal(x.path, "x")
    assert.equal(inner.first.path, "outfit/#0")
    assert.equal(inner.probe.path, "outfit/exposure")
    assert.equal(inner.deeper.path, "outfit/breach/#0")
    assert.equal(inner.second.path, "outfit/#1") // naming a probe does not shift unnamed indices
    assert.equal(top.path, "#0")

    const def = b.build()
    assert.deepEqual(def.groups, [
      { path: "outfit", name: "outfit", parent: "" },
      { path: "outfit/breach", name: "breach", parent: "outfit" },
    ])
    assert.equal(def.nodes[inner.deeper.id].group, "outfit/breach")
  })

  it("keeps two instances of a macro apart", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    const macro = (name: string, input: typeof x) => b.group(name, () => b.unit({ inputs: [input], name: "level" }))
    const one = macro("shy", x)
    const two = macro("shy", x)
    assert.equal(one.path, "shy/level")
    assert.equal(two.path, "shy[2]/level")
  })

  it("restores the group even if the callback throws", () => {
    const b = new BrainBuilder()
    assert.throws(() => b.group("g", () => { throw new Error("boom") }), /boom/)
    assert.equal(b.unit().path, "#0")
  })

  it("lets a running brain address nodes by path and reports groups in snapshots", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    b.group("g", () => b.actuator("out", { inputs: [x] }))
    const brain = new Brain(b.build())
    brain.set("x", 25)
    brain.tick()
    assert.equal(brain.read("g/out"), 25)
    assert.deepEqual(brain.actuators(), { "g/out": 25 })
    const entry = brain.snapshot().entries.find((e) => e.path === "g/out")
    assert.deepEqual(entry, { path: "g/out", name: "out", kind: "actuator", group: "g", polarity: "uni", value: 25, prev: 0, delta: 25 })
  })
})

describe("validation", () => {
  it("reports every problem at once", () => {
    const b = new BrainBuilder()
    const other = new BrainBuilder().sensor("elsewhere")
    const x = b.sensor("x")
    b.sensor("bad/name")
    b.unit({ inputs: [x, other] })
    b.unit({ combine: "product" })
    b.unit({ inputs: [x], memory: 1 })
    b.connect(x, x)
    b.actuator("empty", {})

    assert.throws(
      () => b.build(),
      (error: unknown) => {
        assert.ok(error instanceof DefinitionError)
        const text = error.errors.join("\n")
        assert.match(text, /different builder/)
        assert.match(text, /Cannot connect an input to sensor "x"/)
        assert.match(text, /invalid name "bad\/name"/)
        assert.match(text, /which a "product" unit needs/)
        assert.match(text, /retain 1/)
        assert.match(text, /which an actuator needs/)
        return true
      },
    )
  })

  it("rejects a cycle of same-tick connections and names it", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    const a = b.group("a", () => b.unit({ inputs: [x], name: "u" }))
    const c = b.group("c", () => b.unit({ inputs: [a], name: "u" }))
    b.connect(a, c)
    assert.throws(
      () => b.build(),
      (error: unknown) => {
        const text = (error as DefinitionError).errors.join("\n")
        assert.match(text, /cycle: "(a|c)\/u" -> "(a|c)\/u" -> "(a|c)\/u"/)
        assert.ok(text.includes('"a/u"') && text.includes('"c/u"'))
        return true
      },
    )
  })

  it("rejects a unit reading itself in the same tick, but allows it delayed", () => {
    const direct = new BrainBuilder()
    const u = direct.unit()
    direct.connect(u, u)
    assert.throws(() => direct.build(), /cycle/)

    const delayed = new BrainBuilder()
    const v = delayed.unit()
    delayed.connect(v, prev(v))
    delayed.build()
  })

  it("rejects out-of-range initial values and a clash between a group and a node", () => {
    const b = new BrainBuilder()
    b.sensor("x", { initial: 500 })
    b.group("g", () => b.unit())
    b.sensor("g")
    assert.throws(
      () => b.build(),
      (error: unknown) => {
        const text = (error as DefinitionError).errors.join("\n")
        assert.match(text, /initial value 500/)
        assert.match(text, /Path "g" is used twice/)
        return true
      },
    )
  })

  it("validates a definition loaded from JSON when a brain is made from it", () => {
    const b = new BrainBuilder()
    b.actuator("out", { inputs: [b.sensor("x")] })
    const json = JSON.parse(JSON.stringify(b.build())) as { nodes: { inputs?: { from: number }[] }[] }
    json.nodes[1].inputs![0].from = 99
    assert.throws(() => new Brain(json as unknown as BrainDef), /unknown node 99/)
  })
})

describe("warnings", () => {
  const codes = (def: BrainDef) => (def.warnings ?? []).map((w) => `${w.code}:${w.path}`)

  it("flags constants, ungrounded and unobserved units", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    const unobserved = b.unit({ inputs: [x] })
    const constant = b.unit({ bias: 20 })
    b.actuator("out", { inputs: [[x, 0.5], [constant, 0.5]] })
    const def = b.build()
    assert.deepEqual(codes(def).sort(), [`constant:${constant.path}`, `unobserved:${unobserved.path}`].sort())
  })

  it("flags a unit whose possible range exceeds its polarity", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    const y = b.sensor("y")
    const sum = b.unit({ inputs: [x, y] })
    b.actuator("out", { inputs: [sum] })
    assert.deepEqual(codes(b.build()), [`may-clip:${sum.path}`])
  })

  it("stays quiet for a normalised blend and for one-sided excess", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    const y = b.sensor("y")
    b.actuator("blend", { inputs: [ops.blend(b, [[x, 0.7], [y, 0.3]])] })
    b.actuator("over", { inputs: [ops.over(b, x, 30)] })
    assert.deepEqual(codes(b.build()), [])
  })

  it("does not call a leaky integrator constant", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    b.actuator("level", { inputs: [x], memory: 0.5 })
    assert.ok(!codes(b.build()).some((c) => c.startsWith("constant")))
  })
})

describe("the brain interface", () => {
  const build = () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    const probe = b.unit({ inputs: [x], name: "probe" })
    b.actuator("out", { inputs: [probe] })
    return b.build()
  }

  it("holds a set value and drops a pulse after one tick", () => {
    const brain = new Brain(build())
    brain.set("x", 20)
    brain.pulse("x", 90)
    brain.tick()
    assert.equal(brain.read("out"), 90)
    brain.tick()
    assert.equal(brain.read("out"), 20)
  })

  it("clamps sensor values to the sensor range and rejects non-finite ones", () => {
    const brain = new Brain(build())
    brain.set("x", 500)
    brain.tick()
    assert.equal(brain.read("x"), 100)
    assert.throws(() => brain.set("x", Number.NaN), /cannot be set/)
  })

  it("rejects unknown paths and setting a non-sensor", () => {
    const brain = new Brain(build())
    assert.throws(() => brain.read("nope"), /No node at path "nope"/)
    assert.throws(() => brain.set("out", 1), /not a sensor/)
    assert.throws(() => brain.set("probe", 1), /not a sensor/)
    assert.throws(() => brain.tick(0), /positive integer/)
  })

  it("counts ticks and resets to the initial state", () => {
    const brain = new Brain(build())
    brain.set("x", 40)
    brain.tick(3)
    assert.equal(brain.tickCount, 3)
    assert.equal(brain.read("out"), 40)
    brain.reset()
    assert.equal(brain.tickCount, 0)
    assert.equal(brain.read("out"), 0)
    brain.tick()
    assert.equal(brain.read("out"), 0) // the sensor was released by reset
  })

  it("runs the same from a definition that went through JSON", () => {
    const def = build()
    const copy = new Brain(JSON.parse(JSON.stringify(def)) as BrainDef)
    const original = new Brain(def)
    for (const brain of [original, copy]) {
      brain.set("x", 33)
      brain.tick(2)
    }
    assert.deepEqual(copy.snapshot(), original.snapshot())
  })

  it("does not change when the builder is used further after build()", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    b.actuator("out", { inputs: [x] })
    const def = b.build()
    b.actuator("later", { inputs: [x] })
    assert.equal(def.nodes.length, 2)
  })
})

describe("end to end: a slice of the game's touch chain, built as clusters", () => {
  // intimacy -> intrusion = over(intimacy, allowance), allowance = 0.7 * prev(trust) + 0.3 * snug,
  // and trust is an accumulator that falls with intrusion. Landmark values are the game's: private 100, forehead 5.
  const build = () => {
    const b = new BrainBuilder()
    const snug = b.sensor("snug")
    const touchPrivate = b.sensor("touch.private")
    const touchForehead = b.sensor("touch.forehead")

    // An accumulating field: a unit that reads its own previous value through a delayed edge.
    const trust = b.unit({ name: "trust", initial: 50 })

    b.group("touch", () => {
      const intimacy = b.group("intimacy", () =>
        ops.extreme(b, [ops.gate(b, b.unit({ bias: 100 }), touchPrivate), ops.gate(b, b.unit({ bias: 5 }), touchForehead)]),
      )
      const allowance = b.unit({ inputs: [[prev(trust), 0.7], [snug, 0.3]] })
      const intrusion = b.unit({ inputs: [intimacy, [allowance, -1]], activation: "rectify" })
      b.actuator("pet_intrusion", { inputs: [intrusion] })
      b.connect(trust, [intrusion, -0.1])
    })
    b.connect(trust, prev(trust))
    return new Brain(b.build())
  }

  it("computes intrusion from intimacy and the trust-and-snug allowance", () => {
    const brain = build()
    brain.set("snug", 60)
    brain.pulse("touch.private", 100)
    brain.tick()
    approx(brain.read("touch/pet_intrusion"), 100 - (0.7 * 50 + 0.3 * 60)) // 47
    approx(brain.read("trust"), 50 - 4.7)
  })

  it("lets intrusion wear trust down, which lowers the allowance for the next touch", () => {
    const brain = build()
    brain.set("snug", 60)
    brain.pulse("touch.private", 100)
    brain.tick()
    brain.pulse("touch.private", 100)
    brain.tick()
    approx(brain.read("touch/pet_intrusion"), 100 - (0.7 * 45.3 + 18))
  })

  it("finds a forehead pat within the allowance, so no intrusion and no change in trust", () => {
    const brain = build()
    brain.set("snug", 60)
    brain.pulse("touch.forehead", 100)
    brain.tick(2)
    assert.equal(brain.read("touch/pet_intrusion"), 0)
    approx(brain.read("trust"), 50)
  })
})
