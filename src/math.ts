// Arithmetic shared by the runtime and the static analysis, so the two cannot disagree.

import { RANGE, type Activation, type Polarity } from "./types.ts"

export const clamp = (x: number, polarity: Polarity): number => {
  const [low, high] = RANGE[polarity]
  return x < low ? low : x > high ? high : x
}

export function applyActivation(activation: Activation, x: number, polarity: Polarity): number {
  switch (activation.kind) {
    case "linear":
      return x
    case "rectify":
      return x > 0 ? x : 0
    case "fold":
      return Math.abs(x)
    case "step":
      return x >= activation.threshold ? 100 : RANGE[polarity][0]
    case "sigmoid": {
      const s = 1 / (1 + Math.exp(-activation.steepness * (x - activation.midpoint)))
      return polarity === "bi" ? 200 * s - 100 : 100 * s
    }
  }
}

/** The per-tick `retain` for a decay with the given half-life, when one tick lasts `tickSeconds`. */
export const retainFromHalfLife = (halfLifeSeconds: number, tickSeconds: number): number =>
  Math.pow(0.5, tickSeconds / halfLifeSeconds)
