import { applyActivation, clamp } from "../math.ts"
import type { RuntimeProgram } from "./types.ts"

export function executePrelude(program: RuntimeProgram, state: Float32Array): void {
  for (const instruction of program.prelude) state[instruction.dest] = state[instruction.source]
}

export function executeInstructions(program: RuntimeProgram, state: Float32Array): void {
  for (const instruction of program.instructions) {
    const { dest } = instruction
    switch (instruction.op) {
      case "zero": state[dest] = 0; break
      case "mul": state[dest] = state[instruction.source] * instruction.weight; break
      case "mac": state[dest] += state[instruction.source] * instruction.weight; break
      case "product": state[dest] = (state[dest] * (state[instruction.source] * instruction.weight)) / 100; break
      case "extreme": {
        const candidate = state[instruction.source] * instruction.weight
        if (Math.abs(candidate) > Math.abs(state[dest])) state[dest] = candidate
        break
      }
      case "scale": state[dest] *= instruction.factor; break
      case "add": state[dest] += instruction.value; break
      case "activate": state[dest] = applyActivation(instruction.activation, state[dest], instruction.polarity); break
      case "memory": {
        const kept = instruction.memory.retain * state[instruction.previous]
        const current = state[dest]
        state[dest] = instruction.memory.mode === "integrate" ? kept + current : Math.abs(kept) > Math.abs(current) ? kept : current
        break
      }
      case "clamp": state[dest] = clamp(state[dest], instruction.polarity); break
    }
  }
}
