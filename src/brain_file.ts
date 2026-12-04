import { readFileSync, writeFileSync } from "node:fs"
import type { Polarity } from "./types.ts"
import type { CompiledBrain, CompiledNode } from "./compiled_brain.ts"
import type { CopyInstruction, Instruction, RuntimeProgram } from "./brain_compiler/types.ts"

const MAGIC = Buffer.from([0x43, 0x42, 0x52, 0x41, 0x49, 0x4e, 0x0d, 0x0a])
const FORMAT_VERSION = 1
const HEADER_SIZE = 14

type EncodedNode = [number, string, string | null, "sensor" | "unit" | "actuator", string, Polarity, number]
type EncodedFile = {
  v: 1; n: EncodedNode[]; s: number; c: number[]; i: number[]; a: number[]
  p: CopyInstruction[]; x: Instruction[]; m: [string, number][]; o: number[]
}

/** Encode a compiled brain as a versioned binary container with a compact JSON payload. */
export function encodeBrain(brain: CompiledBrain): Uint8Array {
  const program = brain.program
  const data: EncodedFile = {
    v: 1,
    n: brain.nodes.map((node) => [node.id, node.path, node.name ?? null, node.kind, node.group, node.polarity, node.initial]),
    s: program.stateSize, c: Array.from(program.nodeCells), i: Array.from(program.sensorCells),
    a: Array.from(program.initial), p: [...program.prelude], x: [...program.instructions],
    m: [...program.paths], o: [...program.actuators],
  }
  const payload = Buffer.from(JSON.stringify(data))
  const header = Buffer.alloc(HEADER_SIZE)
  MAGIC.copy(header, 0)
  header.writeUInt16BE(FORMAT_VERSION, 8)
  header.writeUInt32BE(payload.length, 10)
  return Buffer.concat([header, payload])
}

/** Decode and validate a .cbrain byte sequence. No graph analysis or runtime compilation is performed. */
export function decodeBrain(bytes: Uint8Array): CompiledBrain {
  const input = Buffer.from(bytes)
  if (input.length < HEADER_SIZE || !input.subarray(0, 8).equals(MAGIC)) throw new Error("Invalid compiled brain: bad magic or truncated header")
  const version = input.readUInt16BE(8)
  if (version !== FORMAT_VERSION) throw new Error(`Unsupported compiled brain format version ${version}`)
  const length = input.readUInt32BE(10)
  if (length !== input.length - HEADER_SIZE) throw new Error("Invalid compiled brain: payload length mismatch")
  let raw: unknown
  try { raw = JSON.parse(input.subarray(HEADER_SIZE).toString("utf8")) }
  catch { throw new Error("Invalid compiled brain: malformed JSON payload") }
  if (!raw || typeof raw !== "object") throw new Error("Invalid compiled brain: malformed payload")
  const d = raw as Partial<EncodedFile>
  if (d.v !== 1 || !Array.isArray(d.n) || !Number.isSafeInteger(d.s) || (d.s ?? -1) < 0 ||
      !Array.isArray(d.c) || !Array.isArray(d.i) || !Array.isArray(d.a) ||
      !Array.isArray(d.p) || !Array.isArray(d.x) || !Array.isArray(d.m) || !Array.isArray(d.o)) {
    throw new Error("Invalid compiled brain: missing or invalid fields")
  }
  const nodes: CompiledNode[] = d.n.map((row) => {
    if (!Array.isArray(row) || row.length !== 7 || !Number.isInteger(row[0]) ||
        typeof row[1] !== "string" || !(row[2] === null || typeof row[2] === "string") ||
        !["sensor", "unit", "actuator"].includes(row[3]) ||
        typeof row[4] !== "string" || !["uni", "bi"].includes(row[5]) || !Number.isFinite(row[6])) {
      throw new Error("Invalid compiled brain: invalid node metadata")
    }
    const [id, path, name, kind, group, polarity, initial] = row
    return { id, path, ...(name === null ? {} : { name }), kind, group, polarity, initial }
  })
  const size = d.s!
  if (nodes.some((node, index) => node.id !== index) || d.c.length !== nodes.length || d.a.length !== size ||
      d.c.some((cell) => !Number.isInteger(cell) || cell < 0 || cell >= size) ||
      d.i.some((cell) => !Number.isInteger(cell) || cell < 0 || cell >= size) ||
      d.a.some((value) => !Number.isFinite(value)) ||
      d.m.some((entry) => !Array.isArray(entry) || typeof entry[0] !== "string" || !Number.isInteger(entry[1])) ||
      d.o.some((id) => !Number.isInteger(id) || id < 0 || id >= nodes.length)) {
    throw new Error("Invalid compiled brain: inconsistent runtime metadata")
  }
  const program: RuntimeProgram = {
    stateSize: size, nodeCells: Int32Array.from(d.c), sensorCells: Int32Array.from(d.i),
    initial: Float32Array.from(d.a), prelude: d.p, instructions: d.x,
    paths: new Map(d.m), actuators: d.o,
  }
  return { version: 1, nodes, program }
}

export function writeCompiledBrain(brain: CompiledBrain, path: string): void {
  writeFileSync(path, encodeBrain(brain))
}
export function readCompiledBrain(path: string): CompiledBrain {
  return decodeBrain(readFileSync(path))
}
