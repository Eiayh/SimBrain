import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { Brain, BrainBuilder, prev } from "../src/index.ts"
import { compileBrain } from "../src/brain_compiler/index.ts"

describe("flat brain compiler", () => {
  it("lowers weighted sums into one in-place accumulator", () => {
    const b = new BrainBuilder()
    const a = b.sensor("a")
    const c = b.sensor("c")
    const d = b.sensor("d")
    const out = b.actuator("out", { inputs: [[a, 0.5], [c, 0.25], [d, 0.25]] })
    const program = compileBrain(b.build())
    const dest = program.nodeCells[out.id]
    const accumulation = program.instructions.filter((instruction) =>
      (instruction.op === "mul" || instruction.op === "mac") && instruction.dest === dest)
    assert.deepEqual(accumulation.map((instruction) => instruction.op), ["mul", "mac", "mac"])
    assert.equal(program.stateSize, 4)
  })

  it("allocates previous-value cells only for delayed sources and memory", () => {
    const b = new BrainBuilder()
    const sensor = b.sensor("sensor")
    const live = b.sensor("live")
    b.actuator("lag", { inputs: [prev(sensor)] })
    b.actuator("now", { inputs: [live] })
    const program = compileBrain(b.build())
    assert.ok(program.previousCells[sensor.id] >= 0)
    assert.equal(program.previousCells[live.id], -1)
    assert.equal(program.prelude.length, 1)
  })

  it("preserves delayed sensor reads across sensor updates", () => {
    const b = new BrainBuilder()
    const sensor = b.sensor("sensor")
    b.actuator("lag", { inputs: [prev(sensor)] })
    const brain = new Brain(b.build())
    brain.set("sensor", 40)
    brain.tick()
    assert.equal(brain.read("lag"), 0)
    brain.set("sensor", 70)
    brain.tick()
    assert.equal(brain.read("lag"), 40)
  })
})
