// Runtime facade. Compilation lives in brain_compiler; execution is a flat instruction stream.
import { compileBrain } from "./brain_compiler/index.ts"
import { executeInstructions, executePrelude } from "./brain_compiler/interpreter.ts"
import type { RuntimeProgram } from "./brain_compiler/types.ts"
import type { CompiledBrain } from "./compiled_brain.ts"
import type { BrainDef } from "./types.ts"

export class Network {
  readonly program: RuntimeProgram
  readonly size: number
  readonly initial: Float32Array
  readonly sensorIds: readonly number[]
  readonly actuatorIds: readonly number[]
  readonly nodes: CompiledBrain["nodes"]

  constructor(input: BrainDef | CompiledBrain) {
    if ("program" in input) {
      this.program = input.program
      this.nodes = input.nodes
      this.sensorIds = input.nodes.filter((node) => node.kind === "sensor").map((node) => node.id)
    } else {
      this.program = compileBrain(input)
      this.nodes = input.nodes
      this.sensorIds = input.nodes.filter((node) => node.kind === "sensor").map((node) => node.id)
    }
    this.size = this.program.stateSize
    this.initial = this.program.initial
    this.actuatorIds = this.program.actuators
  }

  stepPrelude(state: Float32Array): void { executePrelude(this.program, state) }
  execute(state: Float32Array): void { executeInstructions(this.program, state) }
  cell(nodeId: number): number { return this.program.nodeCells[nodeId] }
}
