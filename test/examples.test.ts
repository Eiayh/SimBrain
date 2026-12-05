import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { describe, it } from "node:test"
import { Brain } from "../src/index.ts"
import { checkBrain, compileBrain } from "../src/lang/index.ts"
import { horse, impulseAndProcessing, type Script } from "../demo/examples/scripts.ts"

const dir = new URL("../demo/examples/", import.meta.url)
const source = (name: string) => readFileSync(new URL(name, dir), "utf8")

/** Runs a script from tick 0 and returns a reader of any node's value at any tick. */
function trace(name: string, script: Script, loops = 1) {
  const brain = new Brain(compileBrain(source(name)))
  const frames: Record<string, number>[] = []
  const paths = brain.def.nodes.map((n) => n.path)
  for (let t = 0; t < script.length * loops; t++) {
    const k = t % script.length
    for (const e of script.events) {
      if (e.at === k) brain.set(e.path, e.value)
      else if ((e.at + e.ticks) % script.length === k) brain.set(e.path, 0)
    }
    brain.tick()
    frames.push(Object.fromEntries(paths.map((p) => [p, brain.read(p)])))
  }
  const range = (path: string, from: number, to: number) => frames.slice(from, to + 1).map((f) => f[path])
  return { at: (path: string, t: number) => frames[t][path], max: (path: string, from: number, to: number) => Math.max(...range(path, from, to)), range }
}

describe("examples", () => {
  it("all compile without errors", () => {
    const files = readdirSync(dir).filter((f) => f.endsWith(".brain"))
    assert.ok(files.length >= 3)
    for (const file of files) assert.deepEqual(checkBrain(source(file)).errors, [], file)
  })

  it("impulse-and-processing: the same bang is boosted by tension and damped by composure", () => {
    const t = trace("impulse-and-processing.brain", impulseAndProcessing)
    const neutral = t.max("impulse/startle", 3, 7)
    const tense = t.max("impulse/startle", 26, 30)
    const composed = t.max("impulse/startle", 54, 58)
    assert.ok(tense > neutral * 1.4, `${tense} vs ${neutral}`) // processing -> impulse, excite
    assert.ok(composed < neutral * 0.6, `${composed} vs ${neutral}`) // processing -> impulse, inhibit
    assert.ok(t.at("processing/tension", 3) > t.at("processing/tension", 2)) // impulse -> processing, excite
    assert.ok(t.at("processing/composure", 54) < t.at("processing/composure", 53)) // impulse -> processing, inhibit
  })

  describe("horse", () => {
    const t = trace("horse.brain", horse)

    it("welcomes a gradual stroke that ends on the hind", () => {
      assert.ok(t.max("combine/alarm", 4, 23) < 15)
      assert.equal(t.max("neigh", 4, 23), 0)
      assert.equal(t.max("flick/spike", 0, 39), 0)
      assert.ok(t.at("move.toward", 22) > 40)
    })

    it("sidesteps and neighs at the same hind pressure when it is sudden", () => {
      assert.ok(t.max("move.away", 40, 44) > 40)
      assert.equal(t.max("neigh", 40, 44), 100)
      assert.ok(t.max("kick", 40, 44) < 10)
    })

    it("kicks at that sudden hind touch once irritated, instead of sidestepping", () => {
      const early = t.max("kick", 40, 44)
      const late = t.max("kick", 90, 94)
      assert.ok(late > 35 && late > 4 * early, `${late} vs ${early}`)
      assert.ok(t.max("move.away", 90, 94) < t.max("move.away", 40, 44) * 0.6)
    })

    it("reacts to the opening gradual stroke differently when irritated", () => {
      assert.ok(t.at("move.toward", 122) < t.at("move.toward", 22) * 0.5)
      assert.ok(t.max("tail.raise", 108, 125) > 50)
      assert.ok(t.max("flick/spike", 108, 125) === 100)
    })

    it("flicks sporadically, as isolated single-tick spikes, once irritated", () => {
      const spikes = t.range("flick/spike", 60, 125).flatMap((v, i) => (v > 0 ? [60 + i] : []))
      assert.ok(spikes.length >= 4, `spikes at ${spikes}`)
      for (let i = 1; i < spikes.length; i++) assert.ok(spikes[i] - spikes[i - 1] > 1)
    })

    it("does not fire on an expected touch", () => {
      // The hind arrives in the middle of a stroke: its onset impulse is shunted to almost nothing.
      assert.ok(t.max("trigger/on.hind", 14, 16) > 15)
      assert.ok(t.max("inhibit/sur.hind", 14, 16) < 3)
    })
  })
})
