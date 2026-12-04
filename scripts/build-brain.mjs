#!/usr/bin/env node
import { readFileSync } from "node:fs"
import { basename, extname, resolve } from "node:path"
import { compileBrain as compileSource } from "../src/lang/index.ts"
import { compileToCompiledBrain } from "../src/compiled_brain.ts"
import { writeCompiledBrain } from "../src/brain_file.ts"

const [inputArg, outputArg] = process.argv.slice(2)
if (!inputArg || process.argv.length > 4 || extname(inputArg) !== ".brain") {
  console.error("Usage: npm run build:brain -- <input.brain> [output.cbrain]")
  process.exitCode = 1
} else {
  try {
    const input = resolve(inputArg)
    const output = resolve(outputArg ?? input.replace(/\.brain$/, ".cbrain"))
    if (extname(output) !== ".cbrain") throw new Error("Output file must use the .cbrain extension")
    const source = readFileSync(input, "utf8")
    const definition = compileSource(source)
    const compiled = compileToCompiledBrain(definition)
    writeCompiledBrain(compiled, output)
    console.log(`${basename(input)} -> ${output}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
