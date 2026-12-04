// The brain language, back half: a syntax tree becomes a `BrainDef` by driving a `BrainBuilder`, so the language
// inherits the builder's validation and the analysis warnings and adds nothing to the data model.

import { BrainBuilder, NodeRef, prev, type Source, type UnitSpec } from "../builder.ts"
import { DefinitionError } from "../errors.ts"
import type { Activation, BrainDef, Combiner, Polarity } from "../types.ts"
import { parse, SyntaxProblem, type Atom, type Diagnostic, type Expr, type Loc, type Modifier, type Stmt } from "./parse.ts"

export type { Diagnostic } from "./parse.ts"

/** A brain source that does not compile. `diagnostics` locate every problem found (line 0 means "no single line"). */
export class BrainSourceError extends DefinitionError {
  readonly diagnostics: readonly Diagnostic[]
  constructor(diagnostics: readonly Diagnostic[]) {
    super(diagnostics.map((d) => (d.line > 0 ? `line ${d.line}:${d.col} ${d.message}` : d.message)))
    this.name = "BrainSourceError"
    this.diagnostics = diagnostics
  }
}

export type CompileResult = {
  /** Present when the source compiled. */
  readonly def?: BrainDef
  /** Empty when `def` is present. */
  readonly errors: readonly Diagnostic[]
  /** The analysis warnings of a compiled brain, located at the line that made each unit. */
  readonly warnings: readonly Diagnostic[]
}

/** Compiles brain source text; never throws for bad input. Use this where problems are shown to a person. */
export function checkBrain(source: string): CompileResult {
  let stmts: Stmt[]
  try {
    stmts = parse(source)
  } catch (e) {
    if (e instanceof SyntaxProblem) return { errors: [{ message: e.message, ...e.loc }], warnings: [] }
    throw e
  }
  return new Compiler().run(stmts)
}

/** Compiles brain source text to a `BrainDef`. Throws a `BrainSourceError` listing every problem. */
export function compileBrain(source: string): BrainDef {
  const result = checkBrain(source)
  if (!result.def) throw new BrainSourceError(result.errors)
  return result.def
}

// ---- compiler -----------------------------------------------------------------------------------------------

/** A weighted input that names a signal not defined yet; it is connected once the whole file has been read. */
type Wire = { readonly name: string; readonly delayed: boolean; readonly weight: number; readonly loc: Loc }

/** The inputs of a unit: those that resolve now, and named ones that may be defined further down. */
type Wiring = { inputs: [Source, number][]; waiting: Wire[]; bias: number; polarities: Polarity[] }

type Pending = Wire & { readonly target: NodeRef; readonly group: string }

const COMBINERS: Readonly<Record<string, Combiner>> = { mean: "mean", product: "product", gate: "product", extreme: "extreme" }
const UNARY = new Set(["over", "under", "invert", "rise", "fall", "delta"])
const FUNCTIONS = [...Object.keys(COMBINERS), ...UNARY].sort().join(", ")

class Compiler {
  private readonly b = new BrainBuilder()
  private readonly errors: Diagnostic[] = []
  /** Group path -> local name -> node. `null` marks a name whose definition failed, so later uses stay quiet. */
  private readonly symbols = new Map<string, Map<string, NodeRef | null>>()
  private readonly pending: Pending[] = []
  private readonly located = new Map<string, Loc>()

  run(stmts: readonly Stmt[]): CompileResult {
    this.block(stmts)
    for (const p of this.pending) {
      const found = this.lookup(p.name, p.group)
      if (found === undefined) this.error(this.notDefined(p.name), p.loc)
      else if (found !== null) this.b.connect(p.target, [p.delayed ? prev(found) : found, p.weight])
    }
    if (this.errors.length > 0) return { errors: this.sorted(), warnings: [] }

    try {
      const def = this.b.build()
      const warnings = (def.warnings ?? []).map((w): Diagnostic => ({ message: `${w.path}: ${w.message}`, ...(this.located.get(w.path) ?? { line: 0, col: 0 }) }))
      return { def, errors: [], warnings }
    } catch (e) {
      if (!(e instanceof DefinitionError)) throw e
      // The analysis names nodes by path in quotes; point at the first one we know the line of.
      for (const message of e.errors) {
        const loc = [...message.matchAll(/"([^"]+)"/g)].map((m) => this.located.get(m[1])).find((l) => l !== undefined)
        this.errors.push({ message, ...(loc ?? { line: 0, col: 0 }) })
      }
      return { errors: this.sorted(), warnings: [] }
    }
  }

  private notDefined(name: string): string {
    const homes = [...this.symbols].filter(([, scope]) => scope.has(name)).map(([group]) => group || "(top level)")
    return homes.length > 1 ? `"${name}" is defined in several groups (${homes.join(", ")}); write group/${name} to pick one` : `"${name}" is not defined`
  }

  private sorted(): Diagnostic[] {
    return [...this.errors].sort((a, b) => a.line - b.line || a.col - b.col)
  }

  private error(message: string, loc: Loc): void {
    this.errors.push({ message, ...loc })
  }

  // ---- statements ----

  private block(stmts: readonly Stmt[]): void {
    for (const stmt of stmts) {
      if (stmt.k === "sensor") this.sensors(stmt)
      else if (stmt.k === "group") this.b.group(stmt.name, () => this.block(stmt.body))
      else this.define(stmt)
    }
  }

  private scope(): Map<string, NodeRef | null> {
    const path = this.b.groupPath
    let scope = this.symbols.get(path)
    if (!scope) this.symbols.set(path, (scope = new Map()))
    return scope
  }

  /** Records a local name in the current group, reporting a repeat. */
  private bind(name: string, node: NodeRef | null, loc: Loc): void {
    const scope = this.scope()
    if (name.includes("/")) {
      this.error(`"${name}" cannot be defined here: a "/" in a name is how another group's name is referred to`, loc)
      scope.set(name, null)
    } else if (scope.has(name)) this.error(`"${name}" is already defined in this group`, loc)
    else scope.set(name, node)
    if (node) this.located.set(node.path, loc)
  }

  private sensors(stmt: Extract<Stmt, { k: "sensor" }>): void {
    for (const entry of stmt.entries) {
      const [low, high] = entry.polarity === "bi" ? [-100, 100] : [0, 100]
      if (entry.initial < low || entry.initial > high) {
        this.error(`Sensor "${entry.name}" starts at ${entry.initial}, outside its ${entry.polarity === "bi" ? "bipolar" : "unipolar"} range ${low}..${high}`, entry.loc)
        this.bind(entry.name, null, entry.loc)
        continue
      }
      this.bind(entry.name, this.b.sensor(entry.name, { polarity: entry.polarity, initial: entry.initial }), entry.loc)
    }
  }

  private define(stmt: Extract<Stmt, { k: "def" }>): void {
    const made = this.unitSpec(stmt.expr, stmt.mods)
    if (!made) {
      this.bind(stmt.name, null, stmt.loc)
      return
    }
    const { spec, waiting } = made
    let node: NodeRef
    if (stmt.kind === "out") node = this.b.actuator(stmt.name, spec)
    else node = this.b.unit(stmt.kind === "probe" ? { ...spec, name: stmt.name } : spec)
    this.later(node, waiting)
    this.bind(stmt.name, node, stmt.loc)
  }

  private later(target: NodeRef, waiting: readonly Wire[]): void {
    for (const wire of waiting) this.pending.push({ ...wire, target, group: this.b.groupPath })
  }

  // ---- names ----

  /** A name's node, `null` if its definition failed, or `undefined` if there is none (yet). */
  private lookup(name: string, from: string): NodeRef | null | undefined {
    const slash = name.lastIndexOf("/")
    const local = name.slice(slash + 1)
    const qualifier = slash < 0 ? "" : name.slice(0, slash)
    const chain = ancestors(from)

    // Innermost group outward; a qualified name is read relative to each of them in turn.
    for (const group of chain) {
      const scope = this.symbols.get(qualifier === "" ? group : group === "" ? qualifier : `${group}/${qualifier}`)
      if (scope?.has(local)) return scope.get(local)
    }
    // A bare name that is unique across the brain can be used from anywhere.
    if (qualifier === "") {
      const hits = [...this.symbols.values()].filter((scope) => scope.has(local))
      if (hits.length === 1) return hits[0].get(local)
    }
    return undefined
  }

  // ---- expressions ----

  private polarityOf(wiring: Wiring): Polarity {
    return wiring.polarities.includes("bi") ? "bi" : "uni"
  }

  /**
   * The weighted inputs of a sum. Parentheses are flattened into it, so `a - (b + c)` is one unit. A call inside a
   * sum becomes its own unit. A name that is not defined yet is kept to be connected once the whole file is read.
   */
  private gather(expr: Expr, scale: number, into: Wiring): void {
    for (const term of expr.terms) {
      const weight = term.weight * scale
      const atom = term.atom
      if (!atom) into.bias += weight
      else if (atom.k === "paren") this.gather(atom.expr, weight, into)
      else this.wire(atom, weight, into)
    }
  }

  private wire(atom: Exclude<Atom, { k: "paren" }>, weight: number, into: Wiring): void {
    if (atom.k === "call") {
      const node = this.callUnit(atom)
      if (node) {
        into.inputs.push([node, weight])
        into.polarities.push(this.b.polarityOf(node))
      }
      return
    }
    const found = this.lookup(atom.name, this.b.groupPath)
    if (found === null) return // its own definition failed and was reported
    if (found === undefined) {
      into.waiting.push({ name: atom.name, delayed: atom.delayed, weight, loc: atom.loc })
      return
    }
    into.inputs.push([atom.delayed ? prev(found) : found, weight])
    into.polarities.push(this.b.polarityOf(found))
  }

  /** One argument as a single weighted input: `0.4 * x` stays an edge, anything bigger becomes a unit of its own. */
  private single(expr: Expr, into: Wiring): void {
    const only = expr.terms.length === 1 ? expr.terms[0] : undefined
    const atom = only?.atom
    if (only && atom && atom.k !== "paren") return this.wire(atom, only.weight, into)
    const node = this.sumUnit(expr)
    if (node) {
      into.inputs.push([node, 1])
      into.polarities.push(this.b.polarityOf(node))
    }
  }

  private sumUnit(expr: Expr): NodeRef | undefined {
    const made = this.unitSpec(expr, [])
    if (!made) return undefined
    const node = this.b.unit(made.spec)
    this.later(node, made.waiting)
    this.located.set(node.path, expr.loc)
    return node
  }

  private callUnit(call: Extract<Atom, { k: "call" }>): NodeRef | undefined {
    const made = this.callSpec(call)
    if (!made) return undefined
    const node = this.b.unit(made.spec)
    this.later(node, made.waiting)
    this.located.set(node.path, call.loc)
    return node
  }

  private number(expr: Expr, what: string): number | undefined {
    if (expr.terms.some((t) => t.atom)) {
      this.error(`Expected a number for ${what}`, expr.loc)
      return undefined
    }
    return expr.terms.reduce((sum, t) => sum + t.weight, 0)
  }

  private arity(call: Extract<Atom, { k: "call" }>, count: number, usage: string): boolean {
    if (call.args.length === count) return true
    this.error(`${call.name}() takes ${count} argument${count === 1 ? "" : "s"}: ${usage}`, call.loc)
    return false
  }

  private callSpec(call: Extract<Atom, { k: "call" }>): { spec: UnitSpec; waiting: Wire[] } | undefined {
    const wiring: Wiring = { inputs: [], waiting: [], bias: 0, polarities: [] }
    const combiner = COMBINERS[call.name]
    if (combiner) {
      if (combiner === "product" && call.args.length < 2) {
        this.error(`${call.name}() needs at least two arguments`, call.loc)
        return undefined
      }
      for (const arg of call.args) this.single(arg, wiring)
      return { spec: { inputs: wiring.inputs, combine: combiner, polarity: this.polarityOf(wiring) }, waiting: wiring.waiting }
    }
    if (!UNARY.has(call.name)) {
      this.error(`Unknown function "${call.name}". The functions are ${FUNCTIONS}`, call.loc)
      return undefined
    }

    const withLimit = call.name === "over" || call.name === "under"
    if (!this.arity(call, withLimit ? 2 : 1, withLimit ? `${call.name}(signal, limit)` : `${call.name}(signal)`)) return undefined
    const limit = withLimit ? this.number(call.args[1], "the limit") : 0
    if (limit === undefined) return undefined

    if (call.name === "delta") {
      this.single(call.args[0], wiring)
      const [source, weight] = wiring.inputs[0] ?? []
      if (wiring.waiting.length > 0 || wiring.inputs.length !== 1 || !(source instanceof NodeRef)) {
        this.error(`delta() needs a signal that is already defined and not delayed`, call.args[0].loc)
        return undefined
      }
      return { spec: { inputs: [[source, weight], [prev(source), -weight]], polarity: "bi" }, waiting: [] }
    }

    this.gather(call.args[0], 1, wiring)
    const flip = call.name === "under" || call.name === "fall" || call.name === "invert" ? -1 : 1
    const flipped = flip === -1 ? negate(wiring) : wiring
    switch (call.name) {
      case "over":
        return { spec: { inputs: flipped.inputs, bias: wiring.bias - limit, activation: "rectify" }, waiting: flipped.waiting }
      case "under":
        return { spec: { inputs: flipped.inputs, bias: limit - wiring.bias, activation: "rectify" }, waiting: flipped.waiting }
      case "rise":
        return { spec: { inputs: flipped.inputs, bias: wiring.bias, activation: "rectify" }, waiting: flipped.waiting }
      case "fall":
        return { spec: { inputs: flipped.inputs, bias: -wiring.bias, activation: "rectify" }, waiting: flipped.waiting }
      default: {
        // invert: the opposite within the range, so 100 - x if unipolar and -x if bipolar.
        const polarity = this.polarityOf(wiring)
        return { spec: { inputs: flipped.inputs, bias: (polarity === "uni" ? 100 : 0) - wiring.bias, polarity }, waiting: flipped.waiting }
      }
    }
  }

  /** The unit a statement defines: its expression, then its modifiers. */
  private unitSpec(expr: Expr, mods: readonly Modifier[]): { spec: UnitSpec; waiting: Wire[] } | undefined {
    const only = expr.terms.length === 1 ? expr.terms[0] : undefined
    let made: { spec: UnitSpec; waiting: Wire[] } | undefined
    if (only?.atom?.k === "call" && only.weight === 1) {
      made = this.callSpec(only.atom)
    } else {
      const wiring: Wiring = { inputs: [], waiting: [], bias: 0, polarities: [] }
      this.gather(expr, 1, wiring)
      made = { spec: { inputs: wiring.inputs, bias: wiring.bias }, waiting: wiring.waiting }
    }
    if (!made) return undefined
    return this.modify(made, mods)
  }

  private modify(made: { spec: UnitSpec; waiting: Wire[] }, mods: readonly Modifier[]): { spec: UnitSpec; waiting: Wire[] } | undefined {
    const spec: UnitSpec = { ...made.spec }
    const seen = new Set<string>()
    let ok = true
    const once = (group: string, mod: Modifier): boolean => {
      if (seen.has(group)) {
        this.error(`"${mod.name}" conflicts with an earlier ${group} modifier on this unit`, mod.loc)
        ok = false
        return false
      }
      seen.add(group)
      return true
    }
    for (const mod of mods) {
      const [a, b] = mod.args
      switch (mod.name) {
        case "bi":
        case "uni":
          if (once("polarity", mod)) spec.polarity = mod.name
          break
        case "init":
          if (once("init", mod)) spec.initial = a
          break
        case "mem":
        case "peak":
          if (once("memory", mod)) {
            if (!(a >= 0 && a < 1)) {
              this.error(`${mod.name} takes a retain from 0 up to but not including 1, got ${a}`, mod.loc)
              ok = false
            } else spec.memory = { retain: a, mode: mod.name === "mem" ? "integrate" : "peak" }
          }
          break
        case "linear":
        case "rectify":
        case "fold":
          if (once("activation", mod)) spec.activation = mod.name
          break
        case "step":
          if (once("activation", mod)) spec.activation = { kind: "step", threshold: a } satisfies Activation
          break
        case "sigmoid":
          if (once("activation", mod)) spec.activation = { kind: "sigmoid", midpoint: a, steepness: b } satisfies Activation
          break
        case "sum":
        case "mean":
        case "product":
        case "extreme":
          if (once("combiner", mod)) spec.combine = mod.name
          break
      }
    }
    return ok ? { spec, waiting: made.waiting } : undefined
  }
}

/** The same wiring with every weight negated (the bias is left to the caller). */
function negate(wiring: Wiring): Wiring {
  return {
    inputs: wiring.inputs.map(([source, weight]): [Source, number] => [source, -weight]),
    waiting: wiring.waiting.map((w) => ({ ...w, weight: -w.weight })),
    bias: wiring.bias,
    polarities: wiring.polarities,
  }
}

/** The group paths from `path` up to the root, innermost first: "a/b" gives "a/b", "a", "". */
function ancestors(path: string): string[] {
  const out: string[] = []
  let current = path
  for (;;) {
    out.push(current)
    if (current === "") return out
    const slash = current.lastIndexOf("/")
    current = slash < 0 ? "" : current.slice(0, slash)
  }
}
