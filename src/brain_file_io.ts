import { readFileSync, writeFileSync } from "node:fs"
import type { CompiledBrain } from "./compiled_brain.ts"
import { decodeBrain, encodeBrain } from "./brain_file.ts"

export function writeCompiledBrain(brain: CompiledBrain, path: string): void {
  writeFileSync(path, encodeBrain(brain))
}
export function readCompiledBrain(path: string): CompiledBrain {
  return decodeBrain(readFileSync(path))
}
