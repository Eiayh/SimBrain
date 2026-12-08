import { compileBrain as compileProgram } from "./brain_compiler/index.ts"
import type { RuntimeProgram } from "./brain_compiler/types.ts"
import type { BrainDef, NodeDef } from "./types.ts"

/** Runtime-facing metadata retained in a compiled brain. Graph wiring is deliberately omitted. */
export type CompiledNode = Pick<NodeDef, "id" | "path" | "name" | "kind" | "group" | "polarity" | "initial">

/** A validated, executable brain with the metadata needed by the public Brain API. */
export type CompiledBrain = {
  readonly version: 1
  readonly nodes: readonly CompiledNode[]
  readonly program: RuntimeProgram
}

/** Compile a validated definition into the representation stored in a .cbrain file. */
export function compileToCompiledBrain(def: BrainDef): CompiledBrain {
  const program = compileProgram(def)
  const nodes = def.nodes.map((node): CompiledNode => ({
    id: node.id,
    path: node.path,
    ...(node.name === undefined ? {} : { name: node.name }),
    kind: node.kind,
    group: node.group,
    polarity: node.polarity,
    initial: node.initial,
  }))
  return { version: 1, nodes, program }
}
