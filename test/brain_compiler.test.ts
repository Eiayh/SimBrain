import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { Brain, BrainBuilder, prev } from "../src/index.ts"
import { compileBrain } from "../src/brain_compiler/index.ts"

describe("domain-specific brain compiler", () => {
  it("lowers a multiplicative gate to one weighted-product instruction", () => {
    const b = new BrainBuilder()
    const a = b.sensor("a")
    const c = b.sensor("c")
    const out = b.actuator("out", { combine: "product", inputs: [[a, 1], [c, 1]] })
    const program = compileBrain(b.build())
    const instruction = program.instructions.find((item) => item.op === "wprod" && item.dest === program.nodeCells[out.id])
    assert.ok(instruction)
    assert.equal(instruction.terms.length, 2)
    assert.equal(program.instructions.some((item) => item.op === "mul" || item.op === "mac" || item.op === "product"), false)
  })

  it("emits delayed-value copies without retaining a previous-cell map", () => {
    const b = new BrainBuilder()
    const sensor = b.sensor("sensor")
    b.actuator("lag", { inputs: [prev(sensor)] })
    const program = compileBrain(b.build())
    assert.equal("previousCells" in program, false)
    assert.equal(program.prelude.length, 1)
  })

  it("schedules an unnamed unit used only through a delayed edge", () => {
    const b = new BrainBuilder()
    const sensor = b.sensor("sensor")
    const intermediate = b.unit({ inputs: [sensor] })
    b.actuator("lag", { inputs: [prev(intermediate)] })
    const brain = new Brain(b.build())
    brain.set("sensor", 40)
    brain.tick()
    assert.equal(brain.read("lag"), 0)
    brain.set("sensor", 70)
    brain.tick()
    assert.equal(brain.read("lag"), 40)
  })
})
