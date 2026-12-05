// Scripted sensor events for each example, in ticks. Plain data, so tests can run an example without a browser.
// An event holds `value` on `path` from tick `at` for `ticks` ticks, then releases it to 0. Events later in the
// list win when one ends on the tick another begins, which is how a gradual ramp is written.

import { SCRIPT, SCRIPT_LENGTH } from "../scene.ts"

export type ScriptEvent = { readonly at: number; readonly path: string; readonly value: number; readonly ticks: number }
export type Script = { readonly length: number; readonly events: readonly ScriptEvent[] }

const ev = (at: number, path: string, value: number, ticks: number): ScriptEvent => ({ at, path, value, ticks })

export const touchReactions: Script = { length: SCRIPT_LENGTH, events: SCRIPT }

export const impulseAndProcessing: Script = {
  length: 76,
  events: [ev(3, "bang", 50, 1), ev(8, "worry", 100, 23), ev(26, "bang", 50, 1), ev(36, "calm", 100, 34), ev(54, "bang", 50, 1)],
}

/** A stroke that travels neck, back, then hind, arriving at the hind in three steps. */
const stroke = (t: number): ScriptEvent[] => [
  ev(t, "touch.neck", 55, 8),
  ev(t + 4, "touch.back", 55, 10),
  ev(t + 10, "touch.hind", 20, 1),
  ev(t + 11, "touch.hind", 40, 1),
  ev(t + 12, "touch.hind", 55, 7),
]

export const horse: Script = {
  length: 150,
  events: [
    ...stroke(4), // A: gradual stroke, welcome
    ev(40, "touch.hind", 60, 3), // B: the same hind pressure, but sudden
    ev(60, "touch.flank", 70, 2), // C: three pokes build irritation
    ev(68, "touch.flank", 70, 2),
    ev(76, "touch.flank", 70, 2),
    ev(90, "touch.hind", 60, 3), // D: sudden hind again, now to an irritated horse
    ...stroke(104), // E: the gradual stroke of A, to an irritated horse
    ev(126, "touch.neck", 40, 18), // F: calm neck stroking to recover
  ],
}
