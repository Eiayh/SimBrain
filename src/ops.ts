// Small node-making helpers: the vocabulary of the earlier interpreter (over, under, invert, gate, ...)
// expressed as ordinary units. Each call creates one unit in the builder's current group and returns it.

import type { BrainBuilder, NodeRef } from "./builder.ts"
import { prev } from "./builder.ts"
import type { Memory, Polarity } from "./types.ts"

type Options = { readonly name?: string }

const widest = (b: BrainBuilder, nodes: readonly NodeRef[]): Polarity => (nodes.some((n) => b.polarityOf(n) === "bi") ? "bi" : "uni")

/** One-sided excess: max(0, x - limit). */
export const over = (b: BrainBuilder, x: NodeRef, limit: number, o: Options = {}): NodeRef =>
  b.unit({ inputs: [x], bias: -limit, activation: "rectify", ...o })

/** One-sided shortfall: max(0, limit - x). */
export const under = (b: BrainBuilder, x: NodeRef, limit: number, o: Options = {}): NodeRef =>
  b.unit({ inputs: [[x, -1]], bias: limit, activation: "rectify", ...o })

/** The opposite within the range: 100 - x for a unipolar value, -x for a bipolar one. */
export const invert = (b: BrainBuilder, x: NodeRef, o: Options = {}): NodeRef => {
  const polarity = b.polarityOf(x)
  return b.unit({ inputs: [[x, -1]], bias: polarity === "uni" ? 100 : 0, polarity, ...o })
}

/** Multiplicative gate: x * by / 100. Passes x in proportion to how active `by` is. */
export const gate = (b: BrainBuilder, x: NodeRef, by: NodeRef, o: Options = {}): NodeRef =>
  b.unit({ inputs: [x, by], combine: "product", polarity: widest(b, [x, by]), ...o })

/** Weighted sum, clamped to the output range. The weights are normally chosen to add to 1. */
export const blend = (b: BrainBuilder, terms: readonly (readonly [NodeRef, number])[], o: Options = {}): NodeRef =>
  b.unit({ inputs: terms, polarity: widest(b, terms.map(([node]) => node)), ...o })

/** The input with the largest magnitude, sign kept. */
export const extreme = (b: BrainBuilder, xs: readonly NodeRef[], o: Options = {}): NodeRef =>
  b.unit({ inputs: xs, combine: "extreme", polarity: widest(b, xs), ...o })

/** The positive part of a signed value. */
export const rise = (b: BrainBuilder, x: NodeRef, o: Options = {}): NodeRef => b.unit({ inputs: [x], activation: "rectify", ...o })

/** The negative part of a signed value, as a positive number. */
export const fall = (b: BrainBuilder, x: NodeRef, o: Options = {}): NodeRef => b.unit({ inputs: [[x, -1]], activation: "rectify", ...o })

/** Change since the previous tick: x - prev(x). Bipolar. */
export const delta = (b: BrainBuilder, x: NodeRef, o: Options = {}): NodeRef =>
  b.unit({ inputs: [x, [prev(x), -1]], polarity: "bi", ...o })

/**
 * Gives a signal a memory. `integrate` accumulates (retain * previous + x); `peak` is a decaying echo that a
 * stronger new value overrides. `retain` is the fraction kept per tick (see `retainFromHalfLife`).
 */
export const leak = (b: BrainBuilder, x: NodeRef, retain: number, mode: Memory["mode"] = "integrate", o: Options = {}): NodeRef =>
  b.unit({ inputs: [x], memory: { retain, mode }, polarity: b.polarityOf(x), ...o })
