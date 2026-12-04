import { Brain, type Frame } from "../src/index.ts"
import { BrainView, legendGradient, type HoverInfo } from "../src/viz/index.ts"
import { SCRIPT, SCRIPT_LENGTH, buildScene } from "./scene.ts"

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

const def = buildScene()
const brain = new Brain(def)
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

const view = new BrainView($("view") as HTMLCanvasElement, def, { onHover: showTip })
$("legend").style.background = legendGradient(-100, 100, 11)

// ---- sensors ---------------------------------------------------------------------------------

const sliders = new Map<string, { input: HTMLInputElement; value: HTMLElement }>()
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
  const t = brain.tickCount % SCRIPT_LENGTH
  for (const event of SCRIPT) {
    if (event.at === t) setSlider(event.path, event.value)
    else if ((event.at + event.ticks) % SCRIPT_LENGTH === t) setSlider(event.path, 0)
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

tickOnce()
setPlaying(true)
view.start()

// Handy in the browser console.
;(window as unknown as { simbrain: unknown }).simbrain = { brain, view, def }
