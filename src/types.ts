// The brain definition: plain, JSON-serialisable data. The builder produces it, the runtime consumes it.
// Nothing in here holds behaviour, so a definition can be stored, diffed, validated and reloaded.

/**
 * Value range of a node's output.
 * - `uni`: 0 to 100, for "how much" signals and boolean-like activation.
 * - `bi`: -100 to 100, for signed signals where negative values inhibit.
 */
export type Polarity = "uni" | "bi"

export const RANGE: Readonly<Record<Polarity, readonly [low: number, high: number]>> = {
  uni: [0, 100],
  bi: [-100, 100],
}

/**
 * How a unit merges its weighted inputs (each input value is multiplied by its edge weight first).
 * - `sum`: the total.
 * - `mean`: the total divided by the number of inputs.
 * - `product`: multiplies on the 0..100 scale, so `a * b / 100`; this is a multiplicative gate.
 * - `extreme`: the input with the largest magnitude, sign kept (the first wins a tie).
 */
export type Combiner = "sum" | "mean" | "product" | "extreme"

/** Applied to `combined + bias`. The result is then clamped to the unit's polarity range. */
export type Activation =
  | { readonly kind: "linear" }
  /** max(0, x): the positive part. Turns a bipolar value or a difference into a one-sided excess. */
  | { readonly kind: "rectify" }
  /** |x|: folds a bipolar value to its magnitude. */
  | { readonly kind: "fold" }
  /** Boolean-like: full output at or above the threshold, otherwise the bottom of the range (0, or -100 if bipolar). */
  | { readonly kind: "step"; readonly threshold: number }
  /** Smooth step, scaled to the unit's range. `steepness` is per stat point (0.1 is gentle, 1 is nearly a step). */
  | { readonly kind: "sigmoid"; readonly midpoint: number; readonly steepness: number }

/**
 * A unit's own previous output feeding back into it, once per tick.
 * - `integrate`: `retain * previous + activated`. A leaky accumulator.
 * - `peak`: whichever has the larger magnitude, `retain * previous` or `activated`. A decaying echo.
 * `retain` is the fraction kept per tick, from 0 up to but not including 1.
 */
export type Memory = { readonly retain: number; readonly mode: "integrate" | "peak" }

/** A connection into a unit. A delayed edge reads the source's value from the end of the previous tick (`prev`). */
export type Edge = { readonly from: number; readonly weight: number; readonly delayed: boolean }

type NodeBase = {
  /** Index into `BrainDef.nodes`. */
  readonly id: number
  /** Address in the group tree: group path, then the node's name, or `#n` for an unnamed node (n counts unnamed nodes in that group). */
  readonly path: string
  /** Present for sensors, actuators and probes. */
  readonly name?: string
  /** Path of the containing group; empty for the root. */
  readonly group: string
  readonly polarity: Polarity
  /** Output before the first tick, and after `reset()`. */
  readonly initial: number
}

/** A value the consumer sets from outside. It has no inputs. */
export type SensorDef = NodeBase & { readonly kind: "sensor" }

/** A computing unit. An `actuator` is a unit the consumer reads as output. */
export type UnitDef = NodeBase & {
  readonly kind: "unit" | "actuator"
  readonly combine: Combiner
  readonly bias: number
  readonly activation: Activation
  readonly memory?: Memory
  readonly inputs: readonly Edge[]
}

export type NodeDef = SensorDef | UnitDef

/** A group in the strict tree. Groups are metadata only: they scope paths and debug views and have no runtime behaviour. */
export type GroupDef = {
  readonly path: string
  readonly name: string
  /** Path of the parent group; empty for a top-level group. */
  readonly parent: string
}

export type WarningCode =
  /** The unit always produces the same value. */
  | "constant"
  /** The possible range before clamping extends outside the unit's polarity range. */
  | "may-clip"
  /** The unit feeds no actuator and no named node, so nothing can observe it. */
  | "unobserved"
  /** No sensor reaches the unit, so it cannot respond to anything. */
  | "ungrounded"

export type Warning = {
  readonly code: WarningCode
  readonly node: number
  readonly path: string
  readonly message: string
}

export type BrainDef = {
  readonly version: 1
  readonly nodes: readonly NodeDef[]
  readonly groups: readonly GroupDef[]
  /** Derived by analysis when the definition is built; ignored when a definition is loaded. */
  readonly warnings?: readonly Warning[]
}
