// A small character brain for the demo: touch and noise in, posture and expression out.
// It exercises everything the view shows: clusters (groups), an accumulating state with a delayed self-edge,
// leaky and echo memory, a bipolar mood, and two stance units that inhibit each other through delayed edges.

import { BrainBuilder, ops, prev, type BrainDef } from "../src/index.ts"

export function buildScene(): BrainDef {
  const b = new BrainBuilder()

  const head = b.sensor("touch.head")
  const hand = b.sensor("touch.hand")
  const priv = b.sensor("touch.private")
  const noise = b.sensor("noise")
  const snug = b.sensor("snug", { initial: 50 })
  const bond = b.sensor("bond", { initial: 50 })

  // How intimate is the touch, and is there any touch at all.
  const { intimacy, contact } = b.group("intimacy", () => {
    const privateZone = b.unit({ inputs: [priv] })
    const handZone = b.unit({ inputs: [[hand, 0.4]] })
    const headZone = b.unit({ inputs: [[head, 0.1]] })
    return { intimacy: ops.extreme(b, [privateZone, handZone, headZone]), contact: ops.extreme(b, [head, hand, priv]) }
  })

  // Touch past what trust and snugness allow is intrusion; touch within it is pleasant. Trust itself drifts
  // toward the bond and is worn down by intrusion: an accumulator that reads its own previous value.
  const { intrusion, pleasant } = b.group("comfort", () => {
    const trust = b.unit({ name: "trust", initial: 50 })
    const allowance = b.unit({ inputs: [[prev(trust), 0.7], [snug, 0.3]] })
    const intrusion = b.unit({ inputs: [intimacy, [allowance, -1]], activation: "rectify" })
    const slack = b.unit({ inputs: [allowance, [intimacy, -1]], activation: "rectify" })
    const pleasant = ops.gate(b, contact, slack)
    b.connect(trust, [prev(trust), 0.98])
    b.connect(trust, [bond, 0.02])
    b.connect(trust, [pleasant, 0.04])
    b.connect(trust, [intrusion, -0.04])
    return { intrusion, pleasant }
  })

  // A sudden rise in noise, held briefly as a decaying echo.
  const startle = b.group("startle", () => {
    const change = ops.delta(b, noise)
    const jolt = ops.rise(b, change)
    return ops.leak(b, jolt, 0.8, "peak", { name: "startle" })
  })

  // Mood: signed valence and unsigned arousal, both with a leak.
  const { valence } = b.group("mood", () => {
    const valence = b.unit({ name: "valence", polarity: "bi", inputs: [[pleasant, 0.12], [intrusion, -0.14], [startle, -0.1]], memory: 0.8 })
    b.unit({ name: "arousal", inputs: [[contact, 0.06], [startle, 0.2], [intrusion, 0.12]], memory: 0.8 })
    return { valence }
  })

  // Approach and withdraw inhibit each other, one tick late (so they can settle rather than lock).
  const { approach, withdraw } = b.group("stance", () => {
    const up = ops.rise(b, valence)
    const down = ops.fall(b, valence)
    const approach = b.unit({ inputs: [[up, 0.9]] })
    const withdraw = b.unit({ inputs: [[down, 0.8], [startle, 0.5], [intrusion, 0.5]] })
    b.connect(approach, [prev(withdraw), -0.7])
    b.connect(withdraw, [prev(approach), -0.7])
    return { approach, withdraw }
  })

  const motor = b.group("motor", () => ({
    lean: ops.gate(b, approach, contact),
    smile: b.unit({ inputs: [valence], activation: { kind: "sigmoid", midpoint: 25, steepness: 0.08 } }),
    posture: b.unit({ inputs: [approach, [withdraw, -1]], polarity: "bi" }),
  }))

  b.actuator("flinch", { inputs: [[startle, 0.8], [intrusion, 0.6]] })
  b.actuator("lean_in", { inputs: [motor.lean] })
  b.actuator("smile", { inputs: [motor.smile] })
  b.actuator("posture", { inputs: [motor.posture], polarity: "bi" })

  return b.build()
}

export type ScriptEvent = { readonly at: number; readonly path: string; readonly value: number; readonly ticks: number }

/** A loop of events, in ticks: a pat on the head, a loud noise, a hand on the back, an unwelcome touch, another pat. */
export const SCRIPT_LENGTH = 64
export const SCRIPT: readonly ScriptEvent[] = [
  { at: 2, path: "touch.head", value: 70, ticks: 5 },
  { at: 12, path: "noise", value: 90, ticks: 3 },
  { at: 22, path: "touch.hand", value: 80, ticks: 7 },
  { at: 36, path: "touch.private", value: 100, ticks: 4 },
  { at: 48, path: "touch.head", value: 60, ticks: 6 },
]
