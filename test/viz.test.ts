import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { Brain, BrainBuilder, ops, prev, type BrainDef } from "../src/index.ts"
import { COOL, NEUTRAL, WARM, activationRgb, hexToRgb, toOklab } from "../src/viz/colors.ts"
import { ForceLayout, bruteRepulsion, repulsion } from "../src/viz/layout.ts"

const dist = (layout: ForceLayout, a: number, b: number) => Math.hypot(layout.x[a] - layout.x[b], layout.y[a] - layout.y[b])
const run = (layout: ForceLayout, steps: number) => {
  for (let i = 0; i < steps; i++) layout.step()
}

describe("activation colour", () => {
  it("is the neutral at 0 and the poles at the ends", () => {
    assert.deepEqual(activationRgb(0), hexToRgb(NEUTRAL))
    assert.deepEqual(activationRgb(100), hexToRgb(WARM))
    assert.deepEqual(activationRgb(-100), hexToRgb(COOL))
  })

  it("gets lighter with magnitude along both arms, with the same number of steps each side", () => {
    for (const sign of [1, -1]) {
      let last = -Infinity
      for (let v = 0; v <= 100; v++) {
        const lightness = toOklab(activationRgb(sign * v))[0]
        assert.ok(lightness >= last - 0.004, `arm ${sign} is not monotonic at ${v}`)
        last = lightness
      }
    }
  })

  it("clamps out-of-range values and treats NaN as neutral", () => {
    assert.deepEqual(activationRgb(500), activationRgb(100))
    assert.deepEqual(activationRgb(-500), activationRgb(-100))
    assert.deepEqual(activationRgb(Number.NaN), activationRgb(0))
  })

  it("makes warm positive and cool negative", () => {
    const [rp, , bp] = activationRgb(80)
    const [rn, , bn] = activationRgb(-80)
    assert.ok(rp > bp)
    assert.ok(bn > rn)
  })
})

describe("repulsion", () => {
  const points = (n: number) => {
    let seed = 7
    const next = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    return { xs: Float64Array.from({ length: n }, () => next() * 600 - 300), ys: Float64Array.from({ length: n }, () => next() * 400 - 200) }
  }

  it("matches the brute-force sum closely (Barnes-Hut)", () => {
    const { xs, ys } = points(200)
    const [ax, ay] = [new Float64Array(200), new Float64Array(200)]
    const [bx, by] = [new Float64Array(200), new Float64Array(200)]
    repulsion(xs, ys, 1600, 0.5, ax, ay)
    bruteRepulsion(xs, ys, 1600, bx, by)
    let error = 0
    let total = 0
    for (let i = 0; i < 200; i++) {
      error += Math.hypot(ax[i] - bx[i], ay[i] - by[i])
      total += Math.hypot(bx[i], by[i])
    }
    assert.ok(error / total < 0.03, `relative error ${error / total}`)
  })

  it("pushes a pair apart equally and oppositely", () => {
    const [fx, fy] = [new Float64Array(2), new Float64Array(2)]
    repulsion(Float64Array.of(0, 10), Float64Array.of(0, 0), 1000, 0.8, fx, fy)
    assert.ok(fx[0] < 0 && fx[1] > 0)
    assert.ok(Math.abs(fx[0] + fx[1]) < 1e-9)
    assert.equal(fy[0], 0)
  })

  it("stays finite when nodes sit on exactly the same point", () => {
    const [fx, fy] = [new Float64Array(30), new Float64Array(30)]
    repulsion(new Float64Array(30), new Float64Array(30), 1600, 0.8, fx, fy)
    assert.ok(Array.from(fx).concat(Array.from(fy)).every(Number.isFinite))
  })
})

describe("force layout", () => {
  const sample = () => {
    const b = new BrainBuilder()
    const a = b.sensor("a")
    const c = b.sensor("c")
    const first = b.group("first", () => {
      const u1 = b.unit({ inputs: [a] })
      const u2 = b.unit({ inputs: [u1] })
      const u3 = b.unit({ inputs: [u2, [prev(u1), 0.5]] })
      return [u1, u2, u3]
    })
    const second = b.group("second", () => {
      const v1 = b.unit({ inputs: [c] })
      const v2 = b.unit({ inputs: [v1] })
      return [v1, v2]
    })
    const out = b.actuator("out", { inputs: [first[2], second[1]] })
    return { def: b.build(), a, c, first, second, out }
  }

  it("pins sensors to the left and actuators to the right, but lets them spread vertically", () => {
    const { def, a, c, out } = sample()
    const layout = new ForceLayout(def)
    run(layout, 800)
    const { width } = layout.options
    for (const sensor of [a, c]) assert.ok(Math.abs(layout.x[sensor.id] + width / 2) < width * 0.1, `sensor x ${layout.x[sensor.id]}`)
    assert.ok(Math.abs(layout.x[out.id] - width / 2) < width * 0.1)
    assert.ok(Math.abs(layout.y[a.id] - layout.y[c.id]) > 20)
    for (const node of def.nodes) {
      if (node.kind !== "unit") continue
      assert.ok(layout.x[node.id] > layout.x[a.id] && layout.x[node.id] < layout.x[out.id], `${node.path} is between the columns`)
    }
  })

  it("settles", () => {
    const { def } = sample()
    const layout = new ForceLayout(def)
    run(layout, 1500)
    assert.ok(layout.energy() < 1e-3, `energy ${layout.energy()}`)
  })

  it("is deterministic for a seed and differs between seeds", () => {
    const { def } = sample()
    const one = new ForceLayout(def, { seed: 3 })
    const two = new ForceLayout(def, { seed: 3 })
    const three = new ForceLayout(def, { seed: 4 })
    for (const l of [one, two, three]) run(l, 50)
    assert.deepEqual(one.x, two.x)
    assert.notDeepEqual(one.y, three.y)
  })

  it("draws members of a group together", () => {
    const { def, first, second } = sample()
    const layout = new ForceLayout(def, { groupPull: 0.03 })
    run(layout, 1500)
    const mean = (pairs: [number, number][]) => pairs.reduce((s, [p, q]) => s + dist(layout, p, q), 0) / pairs.length
    const within = mean([[first[0].id, first[1].id], [first[1].id, first[2].id], [first[0].id, first[2].id], [second[0].id, second[1].id]])
    const across = mean([[first[0].id, second[0].id], [first[1].id, second[1].id], [first[2].id, second[0].id], [first[0].id, second[1].id]])
    assert.ok(within < across, `within ${within}, across ${across}`)
  })

  it("keeps sibling groups from overlapping", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    for (const name of ["one", "two", "three"]) {
      b.group(name, () => {
        const a = b.unit({ inputs: [x] })
        const c = b.unit({ inputs: [a] })
        b.unit({ inputs: [c] })
      })
    }
    const layout = new ForceLayout(b.build())
    run(layout, 1500)
    for (let p = 0; p < 3; p++) {
      for (let q = p + 1; q < 3; q++) {
        const [hp, hq] = [layout.halo(p), layout.halo(q)]
        const gap = Math.hypot(hp.x - hq.x, hp.y - hq.y) - hp.radius - hq.radius
        assert.ok(gap > -12, `groups ${p} and ${q} overlap by ${-gap}`)
      }
    }
  })

  it("pulls connected nodes together", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    const near = b.unit({ inputs: [x], name: "near" })
    const far = b.unit({ name: "far" })
    const def = b.build()
    const layout = new ForceLayout(def, { repulsion: 0, gravity: 0, pinStrength: 0 })
    layout.x[near.id] = 0
    layout.x[x.id] = 900
    layout.y.fill(0)
    layout.x[far.id] = -900
    const before = dist(layout, near.id, x.id)
    run(layout, 200)
    assert.ok(dist(layout, near.id, x.id) < before / 2)
    assert.ok(Math.abs(layout.x[far.id] + 900) < 1e-9) // unconnected, so untouched
  })

  it("lets a grabbed node follow the pointer and spring back on release", () => {
    const { def, first } = sample()
    const layout = new ForceLayout(def)
    run(layout, 800)
    const id = first[1].id
    const home = [layout.x[id], layout.y[id]]
    layout.grab(id, home[0] + 150, home[1])
    run(layout, 150)
    assert.ok(layout.x[id] - home[0] > 60, `moved ${layout.x[id] - home[0]}`)
    layout.release()
    run(layout, 1200)
    assert.ok(Math.abs(layout.x[id] - home[0]) < 40, `returned within ${Math.abs(layout.x[id] - home[0])}`)
  })

  it("exposes the group tree with members of nested groups counted in their ancestors", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    b.group("outer", () => {
      b.unit({ inputs: [x] })
      b.group("inner", () => b.unit({ inputs: [x] }))
    })
    const layout = new ForceLayout(b.build())
    const [outer, inner] = layout.groups
    assert.equal(outer.members.length, 2)
    assert.equal(inner.members.length, 1)
    assert.equal(inner.parent, 0)
    assert.equal(outer.height, 1)
    assert.equal(inner.depth, 1)
  })

  it("handles an empty definition and a single node", () => {
    const empty = new ForceLayout({ version: 1, nodes: [], groups: [] })
    empty.step()
    assert.equal(empty.energy(), 0)
    const b = new BrainBuilder()
    b.sensor("only")
    const single = new ForceLayout(b.build())
    run(single, 50)
    assert.ok(Number.isFinite(single.x[0]))
  })
})

describe("Brain.frame", () => {
  it("copies values and previous values by node id", () => {
    const b = new BrainBuilder()
    const x = b.sensor("x")
    const out = b.actuator("out", { inputs: [ops.delta(b, x)], polarity: "bi" })
    const brain = new Brain(b.build() as BrainDef)
    brain.set("x", 30)
    brain.tick()
    const frame = brain.frame()
    brain.set("x", 80)
    brain.tick()
    assert.equal(frame.tick, 1)
    assert.equal(frame.values[x.id], 30)
    assert.equal(frame.values[out.id], 30)
    assert.equal(brain.frame().prev[x.id], 30)
    assert.equal(brain.frame().values[out.id], 50)
  })
})
