// The brain language, front half: source text to a syntax tree. See `docs/language.md` for the language itself.
//
// The grammar is line-oriented. A statement ends at the end of its line, so there are no semicolons, but a line
// that starts with an operator (`+ - * / |`) continues the one before, and anything inside `( )` may span lines.

export type Loc = { readonly line: number; readonly col: number }

export type Diagnostic = { readonly message: string; readonly line: number; readonly col: number }

/** Thrown by the parser at the first syntax error. */
export class SyntaxProblem extends Error {
  readonly loc: Loc
  constructor(message: string, loc: Loc) {
    super(message)
    this.loc = loc
  }
}

// ---- syntax tree --------------------------------------------------------------------------------------------

export type Atom =
  | { readonly k: "ref"; readonly name: string; readonly delayed: boolean; readonly loc: Loc }
  | { readonly k: "call"; readonly name: string; readonly args: readonly Expr[]; readonly loc: Loc }
  | { readonly k: "paren"; readonly expr: Expr; readonly loc: Loc }

/** `weight * atom`, or a bare constant when there is no atom. */
export type Term = { readonly weight: number; readonly atom?: Atom; readonly loc: Loc }

/** A sum of terms: the only expression form. */
export type Expr = { readonly terms: readonly Term[]; readonly loc: Loc }

export type Modifier = { readonly name: string; readonly args: readonly number[]; readonly loc: Loc }

export type SensorEntry = { readonly name: string; readonly polarity: "uni" | "bi"; readonly initial: number; readonly loc: Loc }

export type Stmt =
  | { readonly k: "sensor"; readonly entries: readonly SensorEntry[] }
  | { readonly k: "def"; readonly kind: "unit" | "probe" | "out"; readonly name: string; readonly expr: Expr; readonly mods: readonly Modifier[]; readonly loc: Loc }
  | { readonly k: "group"; readonly name: string; readonly body: readonly Stmt[]; readonly loc: Loc }

// ---- lexer --------------------------------------------------------------------------------------------------

type Token =
  | { readonly t: "num"; readonly v: number; readonly loc: Loc; readonly nl: boolean }
  | { readonly t: "id"; readonly v: string; readonly loc: Loc; readonly nl: boolean }
  | { readonly t: "p"; readonly v: string; readonly loc: Loc; readonly nl: boolean }
  | { readonly t: "eof"; readonly v: ""; readonly loc: Loc; readonly nl: boolean }

const isIdStart = (c: string) => /[A-Za-z_]/.test(c)
const isIdPart = (c: string) => /[A-Za-z0-9_.]/.test(c)
const isDigit = (c: string) => c >= "0" && c <= "9"

function lex(source: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  let line = 1
  let lineStart = 0
  let nl = true
  const here = (): Loc => ({ line, col: i - lineStart + 1 })

  while (i < source.length) {
    const c = source[i]
    if (c === "\n") {
      i++
      line++
      lineStart = i
      nl = true
    } else if (c === " " || c === "\t" || c === "\r") {
      i++
    } else if (c === "#") {
      while (i < source.length && source[i] !== "\n") i++
    } else if (isDigit(c) || (c === "." && isDigit(source[i + 1] ?? ""))) {
      const loc = here()
      const match = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(source.slice(i))
      const text = match ? match[0] : c
      tokens.push({ t: "num", v: Number(text), loc, nl })
      i += text.length
      nl = false
    } else if (isIdStart(c)) {
      const loc = here()
      let j = i + 1
      // A "/" joins path segments (`group/name`) only when a letter follows, so `x/2` stays a division.
      while (j < source.length && (isIdPart(source[j]) || (source[j] === "/" && isIdStart(source[j + 1] ?? "")))) j++
      tokens.push({ t: "id", v: source.slice(i, j), loc, nl })
      i = j
      nl = false
    } else if ("+-*/(){},|=:".includes(c)) {
      tokens.push({ t: "p", v: c, loc: here(), nl })
      i++
      nl = false
    } else {
      throw new SyntaxProblem(`Unexpected character "${c}"`, here())
    }
  }
  tokens.push({ t: "eof", v: "", loc: { line, col: i - lineStart + 1 }, nl: true })
  return tokens
}

// ---- parser -------------------------------------------------------------------------------------------------

export const KEYWORDS: ReadonlySet<string> = new Set(["sensor", "out", "group", "prev"])

class Parser {
  private pos = 0
  private readonly tokens: readonly Token[]

  constructor(tokens: readonly Token[]) {
    this.tokens = tokens
  }

  private get peek(): Token {
    return this.tokens[this.pos]
  }

  private is(v: string): boolean {
    const tok = this.peek
    return tok.t === "p" && tok.v === v
  }

  private take(): Token {
    return this.tokens[this.pos++]
  }

  private describe(tok: Token): string {
    return tok.t === "eof" ? "the end of the file" : tok.t === "num" ? `the number ${tok.v}` : `"${tok.v}"`
  }

  private expectPunct(v: string, why: string): Token {
    if (!this.is(v)) throw new SyntaxProblem(`Expected "${v}" ${why}, found ${this.describe(this.peek)}`, this.peek.loc)
    return this.take()
  }

  private expectName(why: string): { name: string; loc: Loc } {
    const tok = this.peek
    if (tok.t !== "id") throw new SyntaxProblem(`Expected a name ${why}, found ${this.describe(tok)}`, tok.loc)
    this.take()
    return { name: tok.v, loc: tok.loc }
  }

  private expectNumber(why: string): number {
    let sign = 1
    if (this.is("-")) {
      this.take()
      sign = -1
    }
    const tok = this.peek
    if (tok.t !== "num") throw new SyntaxProblem(`Expected a number ${why}, found ${this.describe(tok)}`, tok.loc)
    this.take()
    return sign * tok.v
  }

  parseProgram(): Stmt[] {
    return this.parseBody(false)
  }

  private parseBody(inGroup: boolean): Stmt[] {
    const stmts: Stmt[] = []
    for (;;) {
      const tok = this.peek
      if (tok.t === "eof") {
        if (inGroup) throw new SyntaxProblem(`This group is missing its closing "}"`, tok.loc)
        return stmts
      }
      if (this.is("}")) {
        if (!inGroup) throw new SyntaxProblem(`This "}" has no matching "{"`, tok.loc)
        return stmts
      }
      stmts.push(this.parseStatement())
    }
  }

  private parseStatement(): Stmt {
    const first = this.peek
    if (first.t !== "id") throw new SyntaxProblem(`A statement starts with a name or a keyword, found ${this.describe(first)}`, first.loc)
    switch (first.v) {
      case "sensor":
        return this.parseSensors()
      case "group":
        return this.parseGroup()
      case "out": {
        this.take()
        const { name, loc } = this.expectName(`after "out"`)
        this.expectPunct("=", `after the actuator name "${name}"`)
        return this.finishDef("out", name, loc)
      }
      case "prev":
        throw new SyntaxProblem(`"prev" is reserved: it delays a reference, as in prev(x)`, first.loc)
    }
    this.take()
    if (this.is("=")) {
      this.take()
      return this.finishDef("unit", first.v, first.loc)
    }
    if (this.is(":")) {
      this.take()
      return this.finishDef("probe", first.v, first.loc)
    }
    throw new SyntaxProblem(`Expected "=" or ":" after "${first.v}", found ${this.describe(this.peek)}`, this.peek.loc)
  }

  private parseSensors(): Stmt {
    this.take()
    const entries: SensorEntry[] = []
    for (;;) {
      const { name, loc } = this.expectName(`in a sensor declaration`)
      let polarity: "uni" | "bi" = "uni"
      const tok = this.peek
      if (tok.t === "id" && !tok.nl && (tok.v === "bi" || tok.v === "uni")) {
        this.take()
        polarity = tok.v
      }
      let initial = 0
      if (this.is("=") && !this.peek.nl) {
        this.take()
        initial = this.expectNumber(`as the initial value of sensor "${name}"`)
      }
      entries.push({ name, polarity, initial, loc })
      if (this.is(",")) this.take()
      else break
    }
    return { k: "sensor", entries }
  }

  private parseGroup(): Stmt {
    const kw = this.take()
    const { name } = this.expectName(`for the group`)
    this.expectPunct("{", `to open group "${name}"`)
    const body = this.parseBody(true)
    this.expectPunct("}", `to close group "${name}"`)
    return { k: "group", name, body, loc: kw.loc }
  }

  private finishDef(kind: "unit" | "probe" | "out", name: string, loc: Loc): Stmt {
    const expr = this.parseExpr()
    const mods: Modifier[] = []
    while (this.is("|")) {
      this.take()
      let any = false
      while (this.peek.t === "id" && (!this.peek.nl || !any)) {
        mods.push(this.parseModifier())
        any = true
      }
      if (!any) throw new SyntaxProblem(`Expected a modifier after "|", found ${this.describe(this.peek)}`, this.peek.loc)
    }
    const next = this.peek
    if (!next.nl && !this.is("}")) throw new SyntaxProblem(`Unexpected ${this.describe(next)} at the end of this statement`, next.loc)
    return { k: "def", kind, name, expr, mods, loc }
  }

  private parseModifier(): Modifier {
    const { name, loc } = this.expectName("as a modifier")
    const arity = MODIFIER_ARITY[name]
    if (arity === undefined) throw new SyntaxProblem(`Unknown modifier "${name}"`, loc)
    const args: number[] = []
    for (let n = 0; n < arity; n++) args.push(this.expectNumber(`after modifier "${name}"`))
    return { name, args, loc }
  }

  // expr := ['+'|'-'] term (('+'|'-') term)*
  private parseExpr(): Expr {
    const loc = this.peek.loc
    const terms: Term[] = []
    let sign = 1
    if (this.is("+") || this.is("-")) sign = this.take().v === "-" ? -1 : 1
    terms.push(this.parseTerm(sign))
    while (this.is("+") || this.is("-")) {
      const op = this.take()
      terms.push(this.parseTerm(op.v === "-" ? -1 : 1))
    }
    return { terms, loc }
  }

  // term := factor (('*' factor) | ('/' number))*, with at most one factor that is not a number
  private parseTerm(sign: number): Term {
    const loc = this.peek.loc
    let weight = sign
    let atom: Atom | undefined
    const factor = () => {
      if (this.is("-")) {
        this.take()
        weight = -weight
      }
      const tok = this.peek
      if (tok.t === "num") {
        this.take()
        weight *= tok.v
        return
      }
      if (atom) throw new SyntaxProblem(`A term can hold only one signal. To multiply two signals, use gate(a, b)`, tok.loc)
      atom = this.parseAtom()
    }
    factor()
    while (this.is("*") || this.is("/")) {
      const op = this.take()
      if (op.v === "/") {
        const divisor = this.expectNumber(`after "/" (only a number can divide)`)
        if (divisor === 0) throw new SyntaxProblem(`Cannot divide by zero`, op.loc)
        weight /= divisor
      } else factor()
    }
    return atom ? { weight, atom, loc } : { weight, loc }
  }

  private parseAtom(): Atom {
    const tok = this.peek
    if (this.is("(")) {
      this.take()
      const expr = this.parseExpr()
      this.expectPunct(")", `to close this "("`)
      return { k: "paren", expr, loc: tok.loc }
    }
    if (tok.t !== "id") throw new SyntaxProblem(`Expected a signal, number or "(", found ${this.describe(tok)}`, tok.loc)
    this.take()
    const open = this.peek
    if (open.t === "p" && open.v === "(" && !open.nl) {
      this.take()
      if (tok.v === "prev") {
        const target = this.expectName(`inside prev(...)`)
        this.expectPunct(")", `to close prev(...)`)
        return { k: "ref", name: target.name, delayed: true, loc: target.loc }
      }
      const args: Expr[] = []
      if (this.is(")")) throw new SyntaxProblem(`${tok.v}() needs arguments`, open.loc)
      for (;;) {
        args.push(this.parseExpr())
        if (this.is(",")) this.take()
        else break
      }
      this.expectPunct(")", `to close ${tok.v}(...)`)
      return { k: "call", name: tok.v, args, loc: tok.loc }
    }
    if (KEYWORDS.has(tok.v)) throw new SyntaxProblem(`"${tok.v}" is a keyword, not a signal`, tok.loc)
    return { k: "ref", name: tok.v, delayed: false, loc: tok.loc }
  }
}

/** Number of numeric arguments each modifier takes. */
export const MODIFIER_ARITY: Readonly<Record<string, number>> = {
  bi: 0,
  uni: 0,
  init: 1,
  mem: 1,
  peak: 1,
  linear: 0,
  rectify: 0,
  fold: 0,
  step: 1,
  sigmoid: 2,
  sum: 0,
  mean: 0,
  product: 0,
  extreme: 0,
}

/** Parses source text. Throws `SyntaxProblem` at the first syntax error. */
export function parse(source: string): Stmt[] {
  return new Parser(lex(source)).parseProgram()
}
