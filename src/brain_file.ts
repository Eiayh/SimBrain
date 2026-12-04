import type { Polarity } from "./types.ts"
import type { CompiledBrain, CompiledNode } from "./compiled_brain.ts"
import type { CopyInstruction, Instruction, RuntimeProgram } from "./brain_compiler/types.ts"

const MAGIC = new Uint8Array([0x43, 0x42, 0x52, 0x41, 0x49, 0x4e, 0x0d, 0x0a])
const FORMAT_VERSION = 1
const HEADER_SIZE = 14

type EncodedNode = [string, string | null, "sensor" | "unit" | "actuator", string, Polarity, number]
type EncodedFile = { v: 1; n: EncodedNode[]; s: number; a: number[]; p: CopyInstruction[]; x: Instruction[] }

/** Encode a compiled brain as a versioned binary container with a compact JSON payload. */
export function encodeBrain(brain: CompiledBrain): Uint8Array {
  const program = brain.program
  const data: EncodedFile = {
    v: 1,
    n: brain.nodes.map((node) => [node.path, node.name ?? null, node.kind, node.group, node.polarity, node.initial]),
    s: program.stateSize, a: Array.from(program.initial),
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
  if (d.v !== 1 || !Array.isArray(d.n) || !Number.isSafeInteger(d.s) || (d.s ?? -1) < 0 ||
      !Array.isArray(d.a) || !Array.isArray(d.p) || !Array.isArray(d.x)) {
    throw new Error("Invalid compiled brain: missing or invalid fields")
  }
  const nodes: CompiledNode[] = d.n.map((row, id) => {
    if (!Array.isArray(row) || row.length !== 6 || typeof row[0] !== "string" ||
        !(row[1] === null || typeof row[1] === "string") ||
        !["sensor", "unit", "actuator"].includes(row[2]) ||
        typeof row[3] !== "string" || !["uni", "bi"].includes(row[4]) || !Number.isFinite(row[5])) {
      throw new Error("Invalid compiled brain: invalid node metadata")
    }
    const [path, name, kind, group, polarity, initial] = row
    return { id, path, ...(name === null ? {} : { name }), kind, group, polarity, initial }
  })
  const size = d.s!
  if (size < nodes.length || d.a.length !== size || d.a.some((value) => !Number.isFinite(value)) ||
      nodes.some((node, id) => !node.path || d.a![id] !== node.initial) ||
      new Set(nodes.map((node) => node.path)).size !== nodes.length) {
    throw new Error("Invalid compiled brain: inconsistent runtime metadata")
  }
  const program: RuntimeProgram = {
    stateSize: size,
    nodeCells: Int32Array.from(nodes, (node) => node.id),
    sensorCells: Int32Array.from(nodes.filter((node) => node.kind === "sensor"), (node) => node.id),
    initial: Float32Array.from(d.a),
    prelude: d.p,
    instructions: d.x,
    paths: new Map(nodes.map((node) => [node.path, node.id])),
    actuators: nodes.filter((node) => node.kind === "actuator").map((node) => node.id),
  }
  return { version: 1, nodes, program }
}
