import type { Polarity } from "./types.ts"
import type { CompiledBrain, CompiledNode } from "./compiled_brain.ts"
import type { CopyInstruction, Instruction, RuntimeProgram } from "./brain_compiler/types.ts"

const MAGIC = new Uint8Array([0x43, 0x42, 0x52, 0x41, 0x49, 0x4e, 0x0d, 0x0a])
const FORMAT_VERSION = 1
const HEADER_SIZE = 14

type EncodedNode = [string, string | null, "sensor" | "unit" | "actuator", string, Polarity, number]
type EncodedFile = { n: EncodedNode[]; s: number; a: number[]; p: CopyInstruction[]; x: Instruction[] }

/** Encode a compiled brain as a versioned binary container with a compact JSON payload. */
export function encodeBrain(brain: CompiledBrain): Uint8Array {
  const program = brain.program
  const data: EncodedFile = {
    n: brain.nodes.map((node) => [node.path, node.name ?? null, node.kind, node.group, node.polarity, node.initial]),
    s: program.stateSize, a: Array.from(program.initial.slice(brain.nodes.length)),
    p: [...program.prelude], x: [...program.instructions],
  }
  const payload = new TextEncoder().encode(JSON.stringify(data))
  const bytes = new Uint8Array(HEADER_SIZE + payload.length)
  bytes.set(MAGIC, 0)
  const header = new DataView(bytes.buffer)
  header.setUint16(8, FORMAT_VERSION, false)
  header.setUint32(10, payload.length, false)
  bytes.set(payload, HEADER_SIZE)
  return bytes
}

/** Decode and validate a .cbrain byte sequence. No graph analysis or runtime compilation is performed. */
export function decodeBrain(bytes: Uint8Array): CompiledBrain {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  if (input.length < HEADER_SIZE || MAGIC.some((byte, index) => input[index] !== byte)) throw new Error("Invalid compiled brain: bad magic or truncated header")
  const header = new DataView(input.buffer, input.byteOffset, input.byteLength)
  const version = header.getUint16(8, false)
  if (version !== FORMAT_VERSION) throw new Error(`Unsupported compiled brain format version ${version}`)
  const length = header.getUint32(10, false)
  if (length !== input.length - HEADER_SIZE) throw new Error("Invalid compiled brain: payload length mismatch")
  let raw: unknown
  try { raw = JSON.parse(new TextDecoder().decode(input.subarray(HEADER_SIZE))) }
  catch { throw new Error("Invalid compiled brain: malformed JSON payload") }
  if (!raw || typeof raw !== "object") throw new Error("Invalid compiled brain: malformed payload")
  const d = raw as Partial<EncodedFile>
  if (!Array.isArray(d.n) || !Number.isSafeInteger(d.s) || (d.s ?? -1) < 0 ||
      !Array.isArray(d.a) || !Array.isArray(d.p) || !Array.isArray(d.x)) {
    throw new Error("Invalid compiled brain: missing or invalid fields")
  }
  const size = d.s!
  if (size < d.n.length || d.a.length !== size - d.n.length || d.a.some((value) => !Number.isFinite(value))) {
    throw new Error("Invalid compiled brain: invalid cell count or initial values")
  }
  const nodes: CompiledNode[] = d.n.map((row, id) => {
    if (!Array.isArray(row) || row.length !== 6 || typeof row[0] !== "string" ||
        !(row[1] === null || typeof row[1] === "string") ||
        !["sensor", "unit", "actuator"].includes(row[2]) ||
        typeof row[3] !== "string" || !["uni", "bi"].includes(row[4]) ||
        !row[0] || !Number.isFinite(row[5])) {
      throw new Error("Invalid compiled brain: invalid node metadata")
    }
    const [path, name, kind, group, polarity, initial] = row
    return { id, path, ...(name === null ? {} : { name }), kind, group, polarity, initial }
  })
  if (new Set(nodes.map((node) => node.path)).size !== nodes.length) {
    throw new Error("Invalid compiled brain: duplicate node paths")
  }
  const validCell = (cell: unknown): cell is number => Number.isInteger(cell) && (cell as number) >= 0 && (cell as number) < size
  const validPolarity = (value: unknown): value is Polarity => value === "uni" || value === "bi"
  const validActivation = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return false
    const activation = value as Record<string, unknown>
    if (activation.kind === "linear" || activation.kind === "rectify" || activation.kind === "fold") return true
    if (activation.kind === "step") return Number.isFinite(activation.threshold)
    return activation.kind === "sigmoid" && Number.isFinite(activation.midpoint) && Number.isFinite(activation.steepness)
  }
  const validMemory = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return false
    const memory = value as Record<string, unknown>
    return Number.isFinite(memory.retain) && (memory.retain as number) >= 0 && (memory.retain as number) < 1 &&
      (memory.mode === "integrate" || memory.mode === "peak")
  }
  const validPrelude = d.p.every((item) => item && item.op === "copy" && validCell(item.dest) && validCell(item.source))
  const validInstructions = d.x.every((item) => {
    if (!item || typeof item !== "object" || !validCell(item.dest)) return false
    switch (item.op) {
      case "zero": return true
      case "wsum":
      case "wmean":
      case "wprod":
      case "wextreme":
        return Array.isArray(item.terms) && item.terms.length > 0 &&
          item.terms.every((term) => term && validCell(term.source) && Number.isFinite(term.weight))
      case "shape":
        return Number.isFinite(item.bias) && validActivation(item.activation) && validPolarity(item.polarity)
      case "memory":
        return validCell(item.previous) && validMemory(item.memory)
      case "clamp":
        return validPolarity(item.polarity)
      default: return false
    }
  })
  if (!validPrelude || !validInstructions) throw new Error("Invalid compiled brain: invalid runtime instructions")
  const initial = new Float32Array(size)
  nodes.forEach((node) => { initial[node.id] = node.initial })
  initial.set(d.a, nodes.length)
  const program: RuntimeProgram = {
    stateSize: size,
    nodeCells: Int32Array.from(nodes, (node) => node.id),
    sensorCells: Int32Array.from(nodes.filter((node) => node.kind === "sensor"), (node) => node.id),
    initial,
    prelude: d.p,
    instructions: d.x,
    paths: new Map(nodes.map((node) => [node.path, node.id])),
    actuators: nodes.filter((node) => node.kind === "actuator").map((node) => node.id),
  }
  return { version: 1, nodes, program }
}
