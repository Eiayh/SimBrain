# The brain language

A terse text format for brains. It compiles through `BrainBuilder`, so the result is the same plain `BrainDef`, with the same validation and warnings.

```ts
import { compileBrain, checkBrain } from "simbrain/lang"

const def = compileBrain(text)   // throws BrainSourceError (a DefinitionError) listing every problem
const r = checkBrain(text)       // never throws: { def?, errors, warnings }, each with line and col
```

The example brains are in `demo/examples/` (`horse.brain`, `impulse-and-processing.brain`, `touch-reactions.brain`). `npm run demo` opens it in an editor beside the live view; edits apply as you type.

## Example

```
sensor touch, bond = 50, mood bi        # sensors: name [bi] [= initial]
group comfort {
  allowance = 0.7*prev(trust) + 0.3*bond      # anonymous unit, local name "allowance"
  excess = rise(touch - allowance)
  trust: 0.98*prev(trust) + 0.02*bond | init 50   # "name:" makes it a named probe
}
out unease = excess | mem 0.9                   # actuator
```

## Statements

| Form | Meaning |
| --- | --- |
| `sensor a, b bi, c = 50` | Sensors. `bi` makes one bipolar; `= n` is its initial value. |
| `x = expr` | An anonymous unit, known as `x` in its group. |
| `x: expr` | The same, but named: a probe, visible by name in debugging. |
| `out x = expr` | An actuator, read by the consumer. |
| `group g { ... }` | A group, nested freely. Metadata only. |

`#` starts a comment. A statement ends at the end of its line; a line starting with `+ - * / |` continues the previous one, and anything inside `( )` may span lines.

## Expressions

An expression is a weighted sum: `0.4*a - b/2 + 10`. Weights are numbers, a lone constant is the bias, and `prev(x)` reads `x` from the previous tick (this is how recurrence works). Parentheses flatten into the sum, so `2*(a + b)` is still one unit. Multiplying two signals is `gate(a, b)`.

| Function | Result |
| --- | --- |
| `over(x, L)` / `under(x, L)` | `max(0, x - L)` / `max(0, L - x)` |
| `rise(x)` / `fall(x)` | positive part of `x` / of `-x` |
| `invert(x)` | `100 - x`, or `-x` if bipolar |
| `delta(x)` | `x - prev(x)`, bipolar. `x` must be a plain signal. |
| `gate(a, b)`, `product(...)` | `a * b / 100` |
| `mean(...)`, `extreme(...)` | combiners over their weighted arguments, e.g. `extreme(a, 0.4*b)` |

`x` in a function can itself be a sum (`over(a - b, 10)` is one unit). A function used inside a sum becomes its own anonymous unit.

## Modifiers

After the expression, `| word word ...` (a modifier may start on the next line):

`bi`, `uni` (output range; default `uni`, or the widest input for combiner functions) · `init n` · `mem r` (leaky accumulator, retain `r`) · `peak r` (decaying echo) · `rectify`, `fold`, `linear`, `step t`, `sigmoid mid steepness` (activation) · `sum`, `mean`, `product`, `extreme` (combiner).

## Names

Names are letters, digits, `_` and `.` (so `touch.head` is fine). A name resolves from the current group outward, then as `group/name` relative to those groups, then as a bare name if only one group defines it. Names may be used before their definition (needed for mutual inhibition); same-tick cycles are reported with the line, and `prev(...)` breaks one. A forward reference counts as unipolar when `invert` or a combiner infers its range, so add `bi` explicitly if it matters.
