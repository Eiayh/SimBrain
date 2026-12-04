import { applyActivation, clamp } from "../math.ts"
import type { RuntimeProgram } from "./types.ts"

export function executePrelude(program: RuntimeProgram, state: Float32Array): void {
  for (const instruction of program.prelude) state[instruction.dest] = state[instruction.source]
}

export function executeInstructions(program: RuntimeProgram, state: Float32Array): void {
  for (const instruction of program.instructions) {
    const { dest } = instruction
    switch (instruction.op) {
      case "zero":
        state[dest] = 0
        break
      case "wsum":
      case "wmean": {
        const first = instruction.terms[0]
        let total = Math.fround(state[first.source] * first.weight)
        for (let i = 1; i < instruction.terms.length; i++) {
          const term = instruction.terms[i]
          total = Math.fround(total + state[term.source] * term.weight)
        }
        state[dest] = total
        if (instruction.op === "wmean") state[dest] = state[dest] / instruction.terms.length
        break
      }
      case "wprod": {
        const first = instruction.terms[0]
        let product = Math.fround(state[first.source] * first.weight)
        for (let i = 1; i < instruction.terms.length; i++) {
          const term = instruction.terms[i]
          product = Math.fround(product * (state[term.source] * term.weight) / 100)
        }
        state[dest] = product
        break
      }
      case "wextreme": {
        const first = instruction.terms[0]
        let value = Math.fround(state[first.source] * first.weight)
        for (let i = 1; i < instruction.terms.length; i++) {
          const term = instruction.terms[i]
          const candidate = state[term.source] * term.weight
          if (Math.abs(candidate) > Math.abs(value)) value = Math.fround(candidate)
        }
        state[dest] = value
        break
      }
      case "shape":
        state[dest] = applyActivation(instruction.activation, Math.fround(state[dest] + instruction.bias), instruction.polarity)
        break
      case "memory": {
        const kept = instruction.memory.retain * state[instruction.previous]
        const current = state[dest]
        state[dest] = instruction.memory.mode === "integrate"
          ? kept + current
          : Math.abs(kept) > Math.abs(current) ? kept : current
        break
      }
      case "clamp":
        state[dest] = clamp(state[dest], instruction.polarity)
        break
    }
  }
}
