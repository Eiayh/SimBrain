import { Brain, type BrainDef, type Frame } from "../src/index.ts"
import { BrainView, legendGradient, type HoverInfo } from "../src/viz/index.ts"
import { checkBrain, type Diagnostic } from "../src/lang/index.ts"
import { examples, type Example } from "./examples/index.ts"

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

let example: Example = examples[0]
const initial = checkBrain(example.source)
if (!initial.def) throw new Error(`The example "${example.title}" does not compile`)
let def: BrainDef = initial.def
let brain = new Brain(def)
const history: Frame[] = []
const HISTORY = 300

// ---- view and tooltip ------------------------------------------------------------------------

const tip = $("tip")
const fmt = (n: number) => (Math.abs(n) < 0.05 ? "0" : n.toFixed(1))

function showTip(info: HoverInfo | null, x: number, y: number): void {
  if (!info) {
    tip.style.display = "none"
    return
  }
  const delta = info.delta
  tip.innerHTML = `
    <div class="path">${info.name ?? info.path}</div>
    <div class="dim">${info.path === (info.name ?? info.path) ? "" : info.path + " · "}${info.kind} · ${info.polarity === "bi" ? "bipolar" : "unipolar"}</div>
    <table>
      <tr><td class="dim">value</td><td>${fmt(info.value)}</td></tr>
      <tr><td class="dim">previous</td><td>${fmt(info.prev)}</td></tr>
      <tr><td class="dim">change</td><td>${delta > 0 ? "+" : ""}${fmt(delta)}</td></tr>
    </table>`
  tip.style.display = "block"
  const width = tip.offsetWidth
  tip.style.left = `${Math.min(window.innerWidth - width - 8, x + 16)}px`
  tip.style.top = `${Math.min(window.innerHeight - tip.offsetHeight - 8, y + 16)}px`
}

let view = new BrainView($("view") as HTMLCanvasElement, def, { onHover: showTip })
$("legend").style.background = legendGradient(-100, 100, 11)

// ---- sensors ---------------------------------------------------------------------------------

const sliders = new Map<string, { input: HTMLInputElement; value: HTMLElement }>()

function buildSliders(): void {
  sliders.clear()
  $("sensors").replaceChildren()
  for (const node of def.nodes) {
    if (node.kind !== "sensor") continue
    const row = document.createElement("div")
    row.className = "sensor"
    const [low, high] = node.polarity === "bi" ? [-100, 100] : [0, 100]
    row.innerHTML = `<span class="name">${node.path}</span><span class="val">${node.initial}</span>
      <input type="range" min="${low}" max="${high}" step="1" value="${node.initial}" aria-label="${node.path}"><button type="button">pulse</button>`
    const input = row.querySelector("input") as HTMLInputElement
    const value = row.querySelector(".val") as HTMLElement
    sliders.set(node.path, { input, value })
    input.addEventListener("input", () => {
      demo.checked = false
      brain.set(node.path, Number(input.value))
      value.textContent = input.value
    })
    ;(row.querySelector("button") as HTMLButtonElement).addEventListener("click", () => {
      demo.checked = false
      brain.pulse(node.path, high)
      if (!playing) tickOnce()
    })
    $("sensors").append(row)
  }
}
buildSliders()

function setSlider(path: string, v: number): void {
  const slider = sliders.get(path)
  if (!slider) return
  slider.input.value = String(v)
  slider.value.textContent = String(v)
  brain.set(path, v)
}

// ---- running ---------------------------------------------------------------------------------

const demo = $("demo") as HTMLInputElement
const scrubber = $("scrubber") as HTMLInputElement
let playing = true
let timer = 0
let scrubbing = false

function runScript(): void {
  if (!demo.checked) return
  const { length, events } = example.script
  const t = brain.tickCount % length
  for (const event of events) {
    if (event.at === t) setSlider(event.path, event.value)
    else if ((event.at + event.ticks) % length === t) setSlider(event.path, 0)
  }
}

function tickOnce(): void {
  runScript()
  brain.tick()
  const frame = brain.frame()
  history.push(frame)
  if (history.length > HISTORY) history.shift()
  scrubbing = false
  view.setFrame(frame)
  updateScrubber()
}

function updateScrubber(): void {
  scrubber.max = String(Math.max(0, history.length - 1))
  if (!scrubbing) scrubber.value = scrubber.max
  const shown = history[Number(scrubber.value)]
  $("tick").textContent = `tick ${brain.tickCount}`
  $("scrubLabel").textContent = scrubbing && shown ? `tick ${shown.tick}` : "live"
}

function setPlaying(next: boolean): void {
  playing = next
  clearInterval(timer)
  if (playing) timer = window.setInterval(tickOnce, 1000 / Number(($("speed") as HTMLSelectElement).value))
  const button = $("play")
  button.textContent = playing ? "Pause" : "Play"
  button.setAttribute("aria-pressed", String(playing))
}

$("play").addEventListener("click", () => setPlaying(!playing))
$("step").addEventListener("click", () => {
  setPlaying(false)
  tickOnce()
})
$("speed").addEventListener("change", () => playing && setPlaying(true))
$("reset").addEventListener("click", () => {
  brain.reset()
  history.length = 0
  for (const [path, { input }] of sliders) {
    const node = def.nodes.find((n) => n.path === path)
    if (node) setSlider(path, node.initial)
    input.value = String(node?.initial ?? 0)
  }
  tickOnce()
})
scrubber.addEventListener("input", () => {
  setPlaying(false)
  scrubbing = Number(scrubber.value) < history.length - 1
  const frame = history[Number(scrubber.value)]
  if (frame) view.setFrame(frame)
  updateScrubber()
})

// ---- editor ----------------------------------------------------------------------------------

const editor = $("source") as HTMLTextAreaElement
const status = $("status")
const problems = $("problems")
const picker = $("example") as HTMLSelectElement
const blurb = $("blurb")
for (const ex of examples) picker.add(new Option(ex.title, ex.id))
blurb.textContent = example.blurb
editor.value = example.source

function report(errors: readonly Diagnostic[], warnings: readonly Diagnostic[], nodes?: number): void {
  const where = (d: Diagnostic) => (d.line > 0 ? `line ${d.line}:${d.col}  ` : "")
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;")
  status.textContent = errors.length > 0 ? `${errors.length} error${errors.length === 1 ? "" : "s"} (showing the last good brain)` : `Applied: ${nodes} nodes, ${warnings.length} warning${warnings.length === 1 ? "" : "s"}`
  status.className = errors.length > 0 ? "bad" : "ok"
  problems.innerHTML =
    errors.map((d) => `<li class="err" data-line="${d.line}">${esc(where(d) + d.message)}</li>`).join("") +
    warnings.map((d) => `<li class="warn" data-line="${d.line}">${esc(where(d) + d.message)}</li>`).join("")
}

function apply(): void {
  const result = checkBrain(editor.value)
  report(result.errors, result.warnings, result.def?.nodes.length)
  if (!result.def) return
  def = result.def
  brain = new Brain(def)
  history.length = 0
  view.destroy()
  view = new BrainView($("view") as HTMLCanvasElement, def, { onHover: showTip })
  buildSliders()
  tickOnce()
  view.start()
}

function gotoLine(line: number): void {
  if (line < 1) return
  const offset = editor.value.split("\n").slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0)
  editor.focus()
  editor.setSelectionRange(offset, offset + (editor.value.split("\n")[line - 1]?.length ?? 0))
}
problems.addEventListener("click", (e) => gotoLine(Number((e.target as HTMLElement).dataset.line ?? 0)))

let debounce = 0
editor.addEventListener("input", () => {
  clearTimeout(debounce)
  debounce = window.setTimeout(apply, 350)
})
editor.addEventListener("keydown", (e) => {
  if (e.key === "Tab") {
    e.preventDefault()
    editor.setRangeText("  ", editor.selectionStart, editor.selectionEnd, "end")
  }
})
function loadExample(next: Example): void {
  example = next
  blurb.textContent = next.blurb
  editor.value = next.source
  picker.value = next.id
  demo.checked = true
  apply()
}
picker.addEventListener("change", () => loadExample(examples.find((e) => e.id === picker.value) ?? examples[0]))
$("restore").addEventListener("click", () => loadExample(example))

report([], initial.warnings, def.nodes.length)
tickOnce()
setPlaying(true)
view.start()

// Handy in the browser console.
;(window as unknown as { simbrain: unknown }).simbrain = { brain, view, def }
