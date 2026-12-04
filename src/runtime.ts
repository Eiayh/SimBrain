// Runtime facade. Compilation lives in brain_compiler; execution is a flat instruction stream.
import { compileBrain } from "./brain_compiler/index.ts"
import { executeInstructions, executePrelude } from "./brain_compiler/interpreter.ts"
import type { RuntimeProgram } from "./brain_compiler/types.ts"
import type { BrainDef } from "./types.ts"

export class Network {
  readonly program: RuntimeProgram
  readonly size: number
  readonly initial: Float32Array
  readonly sensorIds: readonly number[]
  readonly actuatorIds: readonly number[]

  constructor(def: BrainDef) {
    this.program = compileBrain(def)
    this.size = this.program.stateSize
    this.initial = this.program.initial
    this.sensorIds = Array.from(def.nodes.filter((node) => node.kind === "sensor"), (node) => node.id)
    this.actuatorIds = this.program.actuators
  }

  stepPrelude(state: Float32Array): void {
    executePrelude(this.program, state)
  }

  execute(state: Float32Array): void {
    executeInstructions(this.program, state)
  }

  cell(nodeId: number): number {
    return this.program.nodeCells[nodeId]
  }
}
