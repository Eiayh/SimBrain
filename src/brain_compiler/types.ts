import type { Activation, Combiner, Memory, Polarity } from "../types.ts"

export type WeightedSource = { readonly source: number; readonly weight: number }
export type Instruction =
  | { readonly op: "zero"; readonly dest: number }
  | { readonly op: "wsum"; readonly dest: number; readonly terms: readonly WeightedSource[] }
  | { readonly op: "wmean"; readonly dest: number; readonly terms: readonly WeightedSource[] }
  | { readonly op: "wprod"; readonly dest: number; readonly terms: readonly WeightedSource[] }
  | { readonly op: "wextreme"; readonly dest: number; readonly terms: readonly WeightedSource[] }
  | { readonly op: "shape"; readonly dest: number; readonly bias: number; readonly activation: Activation; readonly polarity: Polarity }
  | { readonly op: "memory"; readonly dest: number; readonly previous: number; readonly memory: Memory }
  | { readonly op: "clamp"; readonly dest: number; readonly polarity: Polarity }

export type CopyInstruction = { readonly op: "copy"; readonly dest: number; readonly source: number }
export type RuntimeProgram = {
  readonly stateSize: number
  readonly nodeCells: Int32Array
  readonly sensorCells: Int32Array
  readonly initial: Float32Array
  readonly prelude: readonly CopyInstruction[]
  readonly instructions: readonly Instruction[]
  readonly paths: ReadonlyMap<string, number>
  readonly actuators: readonly number[]
}
export type SeaNode = {
  readonly id: number
  readonly kind: "unit" | "actuator"
  readonly combine: Combiner
  readonly bias: number
  readonly activation: Activation
  readonly polarity: Polarity
  readonly memory?: Memory
  readonly inputs: readonly { readonly source: number; readonly weight: number; readonly delayed: boolean }[]
}
