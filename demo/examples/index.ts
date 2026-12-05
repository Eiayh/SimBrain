// The demo's examples: each is a brain source plus a looping script of sensor events.
import horseSource from "./horse.brain"
import impulseSource from "./impulse-and-processing.brain"
import touchSource from "./touch-reactions.brain"
import { horse, impulseAndProcessing, touchReactions, type Script } from "./scripts.ts"

export type Example = { readonly id: string; readonly title: string; readonly blurb: string; readonly source: string; readonly script: Script }

export const examples: readonly Example[] = [
  {
    id: "horse",
    title: "Horse petting",
    blurb:
      "The same hind-quarter touch is welcome after a gradual stroke, startling when sudden, and a kick once the horse is irritated. Impulses are triggered, inhibited, directed and combined by clusters; a processing cluster fires sporadic tail flicks.",
    source: horseSource,
    script: horse,
  },
  {
    id: "impulse",
    title: "Impulse and processing",
    blurb: "A fast impulse pathway and a slow processing pathway, and the four crossings between them (each direction, excite and inhibit).",
    source: impulseSource,
    script: impulseAndProcessing,
  },
  {
    id: "touch",
    title: "Touch and noise",
    blurb: "A small character brain: touch and noise in, posture and expression out. Trust, mood and mutual inhibition between approach and withdraw.",
    source: touchSource,
    script: touchReactions,
  },
]
