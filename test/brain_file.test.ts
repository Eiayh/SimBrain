import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import { Brain, compileToCompiledBrain, decodeBrain, encodeBrain } from "../src/index.ts"
import { readCompiledBrain, writeCompiledBrain } from "../src/brain_file_io.ts"
import { compileBrain } from "../src/lang/index.ts"

const source = `sensor input = 10.1, gate = 30
group inner {
  probe = input | mem 0.5
  out result = prev(probe) + input
  out mean = mean(input, gate)
  out product = gate(input, gate)
  out extreme = extreme(input, gate)
  out zero = 0
}`

describe("compiled brain files", () => {
  it("round-trips metadata and the complete executable program", () => {
    const compiled = compileToCompiledBrain(compileBrain(source))
    const loaded = decodeBrain(encodeBrain(compiled))
    assert.deepEqual(loaded.nodes, compiled.nodes)
    assert.deepEqual(loaded.program.prelude, compiled.program.prelude)
    assert.deepEqual(loaded.program.instructions, compiled.program.instructions)
    assert.deepEqual(Array.from(loaded.program.initial), Array.from(compiled.program.initial))
    assert.equal(loaded.program.stateSize, compiled.program.stateSize)
    assert.deepEqual([...loaded.program.paths], [...compiled.program.paths])
    assert.deepEqual(loaded.snapshot(), new Brain(compileBrain(source)).snapshot())
  })

  it("executes equivalently to a normally constructed brain, including delayed and memory state", () => {
    const def = compileBrain(source)
    const ordinary = new Brain(def)
    const loaded = Brain.fromCompiled(decodeBrain(encodeBrain(compileToCompiledBrain(def))))
    for (const value of [20, 60, 10, 90, 30]) {
      ordinary.set("input", value)
      loaded.set("input", value)
      ordinary.tick()
      loaded.tick()
      assert.deepEqual(loaded.actuators(), ordinary.actuators())
      assert.deepEqual(loaded.snapshot(), ordinary.snapshot())
      assert.deepEqual(loaded.frame(), ordinary.frame())
    }
  })

  it("writes and reads .cbrain files", () => {
    const dir = mkdtempSync(join(tmpdir(), "simbrain-"))
    try {
      const path = join(dir, "test.cbrain")
      writeCompiledBrain(compileToCompiledBrain(compileBrain(source)), path)
      const loaded = readCompiledBrain(path)
      assert.equal(loaded.program.stateSize, compileToCompiledBrain(compileBrain(source)).program.stateSize)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it("rejects invalid magic, versions, lengths and malformed payloads", () => {
    const bytes = encodeBrain(compileToCompiledBrain(compileBrain(source)))
    const badMagic = bytes.slice(); badMagic[0] ^= 0xff
    assert.throws(() => decodeBrain(badMagic), /magic/)
    const badVersion = bytes.slice(); badVersion[9] = 2
    assert.throws(() => decodeBrain(badVersion), /version/)
    assert.throws(() => decodeBrain(bytes.slice(0, -1)), /length/)
    const malformed = Buffer.concat([Buffer.from(bytes.slice(0, 14)), Buffer.from("{")])
    malformed.writeUInt32BE(1, 10)
    assert.throws(() => decodeBrain(malformed), /JSON/)
  })
})
