import type { Activation, BrainDef, Combiner, Memory, Polarity } from "../types.ts"

export type Instruction =
  | { readonly op: "zero"; readonly dest: number }
  | { readonly op: "mul"; readonly dest: number; readonly source: number; readonly weight: number }
  | { readonly op: "mac"; readonly dest: number; readonly source: number; readonly weight: number }
  | { readonly op: "product"; readonly dest: number; readonly source: number; readonly weight: number }
  | { readonly op: "extreme"; readonly dest: number; readonly source: number; readonly weight: number }
  | { readonly op: "scale"; readonly dest: number; readonly factor: number }
  | { readonly op: "add"; readonly dest: number; readonly value: number }
  | { readonly op: "activate"; readonly dest: number; readonly activation: Activation; readonly polarity: Polarity }
  | { readonly op: "memory"; readonly dest: number; readonly previous: number; readonly memory: Memory }
  | { readonly op: "clamp"; readonly dest: number; readonly polarity: Polarity }

export type CopyInstruction = { readonly op: "copy"; readonly dest: number; readonly source: number }

export type RuntimeProgram = {
  readonly stateSize: number
  readonly nodeCells: Int32Array
  readonly sensorCells: Int32Array
  /** Cell for each node's previous-tick value, or -1 when no instruction reads it. */
  readonly previousCells: Int32Array
  readonly initial: Float32Array
  readonly prelude: readonly CopyInstruction[]
  readonly instructions: readonly Instruction[]
  readonly paths: ReadonlyMap<string, number>
  readonly actuators: readonly number[]
  readonly definition: BrainDef
}

export type SeaNode = {
  readonly id: number
  readonly combine: Combiner
  readonly bias: number
  readonly activation: Activation
  readonly polarity: Polarity
  readonly memory?: Memory
  readonly inputs: readonly { readonly source: number; readonly weight: number; readonly delayed: boolean }[]
}
