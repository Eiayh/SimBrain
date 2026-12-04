// A canvas view of a brain: the force layout drawn live, nodes coloured by activation.
//
//  - Nodes: sensors are squares (left), actuators diamonds (right), units circles. A named unit (a probe) has a
//    thin outer ring. Fill is the activation colour; the radius grows with |activation| and is a spring, so
//    nodes bob when their value jumps.
//  - Edges: an arrowhead is excitatory, a flat bar is inhibitory, dotted is delayed (`prev`). An edge is coloured by
//    the signal it carries (weight x source value), so active pathways and inhibition light up.
//  - Groups: a soft halo around each group's members, labelled.
//  - Pointer: drag a node (it follows on a spring), drag the background to pan, wheel to zoom, double-click to refit.

import type { Frame } from "../brain.ts"
import type { BrainDef, NodeDef } from "../types.ts"
import { INK, INK_SECONDARY, SURFACE, activationColor } from "./colors.ts"
import { ForceLayout, type LayoutOptions } from "./layout.ts"

export type HoverInfo = {
  readonly id: number
  readonly path: string
  readonly name?: string
  readonly kind: NodeDef["kind"]
  readonly group: string
  readonly polarity: NodeDef["polarity"]
  readonly value: number
  readonly prev: number
  readonly delta: number
}

export type ViewOptions = {
  layout?: Partial<LayoutOptions>
  /** Called as the pointer moves over a node (and as its values change), and with null when it leaves. */
  onHover?: (info: HoverInfo | null, clientX: number, clientY: number) => void
  /** Physics steps run before the first draw, so the view opens roughly settled. Default 250. */
  settleSteps?: number
}

const STEP_MS = 1000 / 60
const BASE_RADIUS = { sensor: 9, actuator: 9.5, unit: 6.5 } as const
const GROW = 6

export class BrainView {
  readonly layout: ForceLayout
  private readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D
  private readonly def: BrainDef
  private readonly options: ViewOptions
  private frame: Frame
  private readonly shown: Float64Array
  private readonly shownPrev: Float64Array
  private readonly radius: Float64Array
  private readonly radiusVel: Float64Array
  private readonly base: Float64Array
  private readonly hasReverse: Uint8Array
  private readonly neighbours: Uint8Array
  private hover = -1
  private pointer = { x: 0, y: 0 }
  private scale = 1
  private ox = 0
  private oy = 0
  private cssWidth = 0
  private cssHeight = 0
  private dpr = 1
  private raf = 0
  private last = 0
  private carry = 0
  private pan: { x: number; y: number; ox: number; oy: number } | null = null
  private fitted = false
  private readonly cleanups: (() => void)[] = []

  constructor(canvas: HTMLCanvasElement, def: BrainDef, options: ViewOptions = {}) {
    const context = canvas.getContext("2d")
    if (!context) throw new Error("This canvas has no 2d context")
    this.canvas = canvas
    this.ctx = context
    this.def = def
    this.options = options
    this.layout = new ForceLayout(def, options.layout)

    const count = def.nodes.length
    const initial = Float64Array.from(def.nodes, (n) => n.initial)
    this.frame = { tick: 0, values: initial, prev: initial }
    this.shown = initial.slice()
    this.shownPrev = initial.slice()
    this.base = Float64Array.from(def.nodes, (n) => BASE_RADIUS[n.kind])
    this.radius = this.base.slice()
    this.radiusVel = new Float64Array(count)
    this.neighbours = new Uint8Array(count)

    // Edges that have a partner running the other way are drawn bowed, so the pair does not overlap.
    this.hasReverse = new Uint8Array(this.layout.edges.length)
    const keys = new Set(this.layout.edges.map((e) => `${e.from}>${e.to}`))
    this.layout.edges.forEach((e, k) => {
      if (e.from !== e.to && keys.has(`${e.to}>${e.from}`)) this.hasReverse[k] = 1
    })

    for (let i = 0; i < (options.settleSteps ?? 250); i++) this.layout.step()
    this.attach()
    this.resize()
  }

  /** Shows a new set of values. Nodes whose value jumped bob and shiver. */
  setFrame(frame: Frame): void {
    if (frame.values.length !== this.def.nodes.length) throw new Error("Frame does not match this brain's node count")
    const old = this.frame
    this.frame = frame
    if (frame.tick !== old.tick) {
      for (let i = 0; i < frame.values.length; i++) {
        const magnitude = Math.abs(frame.values[i] - old.values[i])
        if (magnitude < 1) continue
        this.radiusVel[i] += Math.min(3, magnitude * 0.05)
        const angle = (Math.sin((i + 1) * 12.9898 + frame.tick * 78.233) * 43758.5453) % (2 * Math.PI)
        const push = Math.min(1.5, magnitude * 0.015)
        this.layout.nudge(i, Math.cos(angle) * push, Math.sin(angle) * push)
      }
    }
    this.notifyHover()
  }

  start(): void {
    if (this.raf !== 0) return
    this.last = performance.now()
    const loop = (now: number) => {
      this.advance(now)
      this.draw()
      this.raf = requestAnimationFrame(loop)
    }
    this.raf = requestAnimationFrame(loop)
  }

  stop(): void {
    cancelAnimationFrame(this.raf)
    this.raf = 0
  }

  destroy(): void {
    this.stop()
    for (const cleanup of this.cleanups) cleanup()
    this.cleanups.length = 0
  }

  /** Re-measures the canvas. Called automatically when its size changes. */
  resize(): void {
    const rect = this.canvas.getBoundingClientRect()
    this.dpr = window.devicePixelRatio || 1
    this.cssWidth = Math.max(1, rect.width)
    this.cssHeight = Math.max(1, rect.height)
    this.canvas.width = Math.round(this.cssWidth * this.dpr)
    this.canvas.height = Math.round(this.cssHeight * this.dpr)
    if (!this.fitted) this.fit()
    this.draw()
  }

  /** Where a node is on screen, in client coordinates, for placing overlays. */
  screenPosition(id: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect()
    return { x: rect.left + this.layout.x[id] * this.scale + this.ox, y: rect.top + this.layout.y[id] * this.scale + this.oy }
  }

  /** Scales and centres the whole graph in view. */
  fit(): void {
    const { minX, minY, maxX, maxY } = this.layout.bounds()
    const padX = 110
    const padY = 50
    const scale = Math.min((this.cssWidth - 2 * padX) / Math.max(1, maxX - minX), (this.cssHeight - 2 * padY) / Math.max(1, maxY - minY))
    this.scale = Math.max(0.2, Math.min(1.8, scale))
    this.ox = this.cssWidth / 2 - ((minX + maxX) / 2) * this.scale
    this.oy = this.cssHeight / 2 - ((minY + maxY) / 2) * this.scale
    this.fitted = true
  }

  // -------------------------------------------------------------------------------------------
  // Per-frame update
  // -------------------------------------------------------------------------------------------

  private advance(now: number): void {
    this.carry += Math.min(64, now - this.last)
    this.last = now
    let steps = 0
    while (this.carry >= STEP_MS && steps < 4) {
      if (this.layout.grabbedNode >= 0 || this.layout.energy() > 1e-5) this.layout.step()
      this.carry -= STEP_MS
      steps++
    }
    if (steps === 4) this.carry = 0

    const { values, prev } = this.frame
    for (let i = 0; i < values.length; i++) {
      this.shown[i] += (values[i] - this.shown[i]) * 0.28
      this.shownPrev[i] += (prev[i] - this.shownPrev[i]) * 0.28
      const target = this.base[i] + (GROW * Math.abs(this.shown[i])) / 100
      this.radiusVel[i] = (this.radiusVel[i] + (target - this.radius[i]) * 0.22) * 0.74
      this.radius[i] += this.radiusVel[i]
    }
  }

  // -------------------------------------------------------------------------------------------
  // Drawing
  // -------------------------------------------------------------------------------------------

  draw(): void {
    const { ctx, dpr } = this
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = SURFACE
    ctx.fillRect(0, 0, this.cssWidth, this.cssHeight)
    ctx.setTransform(dpr * this.scale, 0, 0, dpr * this.scale, dpr * this.ox, dpr * this.oy)
    this.drawGroups()
    this.drawEdges()
    this.drawNodes()
    this.drawLabels()
  }

  private drawGroups(): void {
    const { ctx, layout } = this
    const px = 1 / this.scale
    ctx.font = `${11 * px}px system-ui, -apple-system, "Segoe UI", sans-serif`
    ctx.textAlign = "center"
    ctx.textBaseline = "alphabetic"
    for (let g = 0; g < layout.groups.length; g++) {
      const group = layout.groups[g]
      if (group.members.length === 0) continue
      const { x: cx, y: cy, radius } = layout.halo(g)

      ctx.beginPath()
      ctx.arc(cx, cy, radius, 0, Math.PI * 2)
      ctx.fillStyle = "rgba(239,239,239,0.03)"
      ctx.fill()
      ctx.lineWidth = px
      ctx.strokeStyle = "rgba(239,239,239,0.11)"
      ctx.stroke()

      if (this.scale >= 0.35) {
        ctx.lineWidth = 3 * px
        ctx.strokeStyle = SURFACE
        ctx.strokeText(group.name, cx, cy - radius - 4 * px)
        ctx.fillStyle = INK_SECONDARY
        ctx.fillText(group.name, cx, cy - radius - 4 * px)
      }
    }
  }

  private drawEdges(): void {
    const { ctx, layout } = this
    const px = 1 / this.scale
    const { x, y } = layout
    layout.edges.forEach((edge, k) => {
      const dim = this.hover >= 0 && edge.from !== this.hover && edge.to !== this.hover
      const source = edge.delayed ? this.shownPrev[edge.from] : this.shown[edge.from]
      const signal = edge.weight * source
      const t = Math.min(1, (Math.abs(signal) / 100) * 1.5)
      const active = Math.abs(signal) >= 3
      const colour = active ? activationColor(Math.sign(signal) * (40 + 60 * t)) : "rgb(71,71,71)"
      const alpha = (active ? 0.2 + 0.8 * t : 0.6) * (dim ? 0.18 : 1)
      ctx.globalAlpha = alpha
      ctx.strokeStyle = colour
      ctx.fillStyle = colour
      ctx.lineWidth = (1 + 1.6 * t) * px
      ctx.setLineDash(edge.delayed ? [3 * px, 3 * px] : [])

      if (edge.from === edge.to) {
        this.drawLoop(edge.from, ctx.strokeStyle)
        return
      }

      const dx = x[edge.to] - x[edge.from]
      const dy = y[edge.to] - y[edge.from]
      const d = Math.hypot(dx, dy) || 1e-6
      const ux = dx / d
      const uy = dy / d
      const sx = x[edge.from] + ux * (this.radius[edge.from] + 1.5)
      const sy = y[edge.from] + uy * (this.radius[edge.from] + 1.5)
      const ex = x[edge.to] - ux * (this.radius[edge.to] + 3.5)
      const ey = y[edge.to] - uy * (this.radius[edge.to] + 3.5)
      const bend = this.hasReverse[k] ? 0.2 * d : 0
      const cx = (sx + ex) / 2 - uy * bend
      const cy = (sy + ey) / 2 + ux * bend

      ctx.beginPath()
      ctx.moveTo(sx, sy)
      ctx.quadraticCurveTo(cx, cy, ex, ey)
      ctx.stroke()

      // End marker along the curve's final direction: arrowhead for excitatory, flat bar for inhibitory.
      ctx.setLineDash([])
      const tx = ex - cx
      const ty = ey - cy
      const tl = Math.hypot(tx, ty) || 1
      const [ax, ay] = [tx / tl, ty / tl]
      if (edge.weight >= 0) {
        const size = 6 * px
        ctx.beginPath()
        ctx.moveTo(ex + ax * 2 * px, ey + ay * 2 * px)
        ctx.lineTo(ex - ax * size - ay * size * 0.5, ey - ay * size + ax * size * 0.5)
        ctx.lineTo(ex - ax * size + ay * size * 0.5, ey - ay * size - ax * size * 0.5)
        ctx.closePath()
        ctx.fill()
      } else {
        ctx.lineWidth = 2.2 * px
        ctx.beginPath()
        ctx.moveTo(ex - ay * 4.5 * px, ey + ax * 4.5 * px)
        ctx.lineTo(ex + ay * 4.5 * px, ey - ax * 4.5 * px)
        ctx.stroke()
      }
    })
    ctx.globalAlpha = 1
    ctx.setLineDash([])
  }

  /** A small loop above a node: a delayed self-connection, or a leak. */
  private drawLoop(id: number, style: string | CanvasGradient | CanvasPattern): void {
    const { ctx, layout } = this
    const r = this.radius[id]
    ctx.strokeStyle = style
    ctx.beginPath()
    ctx.arc(layout.x[id], layout.y[id] - r - 3.5, 4.5, 0, Math.PI * 2)
    ctx.stroke()
  }

  private drawNodes(): void {
    const { ctx, layout, def } = this
    const px = 1 / this.scale
    // A unit with a leak (memory) shows a small dotted loop: it feeds on its own previous value.
    ctx.setLineDash([3 * px, 3 * px])
    ctx.lineWidth = 1.2 * px
    for (const node of def.nodes) {
      if (node.kind === "sensor" || !node.memory) continue
      ctx.globalAlpha = this.isDimmed(node.id) ? 0.15 : 0.6
      this.drawLoop(node.id, activationColor(this.shown[node.id] >= 0 ? 60 : -60))
    }
    ctx.setLineDash([])
    ctx.globalAlpha = 1

    for (const node of def.nodes) {
      const i = node.id
      const x = layout.x[i]
      const y = layout.y[i]
      const r = this.radius[i]
      ctx.globalAlpha = this.isDimmed(i) ? 0.4 : 1

      ctx.beginPath()
      if (node.kind === "sensor") ctx.roundRect(x - r * 0.95, y - r * 0.95, r * 1.9, r * 1.9, r * 0.25)
      else if (node.kind === "actuator") {
        const q = r * 1.2
        ctx.moveTo(x, y - q)
        ctx.lineTo(x + q, y)
        ctx.lineTo(x, y + q)
        ctx.lineTo(x - q, y)
        ctx.closePath()
      } else ctx.arc(x, y, r, 0, Math.PI * 2)

      ctx.fillStyle = activationColor(this.shown[i])
      ctx.fill()
      // A surface-coloured ring separates overlapping nodes; a faint ink outline keeps neutral nodes visible.
      ctx.lineWidth = 2 * px
      ctx.strokeStyle = SURFACE
      ctx.stroke()
      ctx.lineWidth = 1.2 * px
      ctx.strokeStyle = i === this.hover ? INK : "rgba(239,239,239,0.38)"
      ctx.stroke()

      if (node.kind === "unit" && node.name !== undefined) {
        ctx.beginPath()
        ctx.arc(x, y, r + 3.2, 0, Math.PI * 2)
        ctx.lineWidth = px
        ctx.strokeStyle = INK_SECONDARY
        ctx.stroke()
      }
    }
    ctx.globalAlpha = 1
  }

  private drawLabels(): void {
    if (this.scale < 0.3) return
    const { ctx, layout, def } = this
    const px = 1 / this.scale
    ctx.textBaseline = "middle"
    for (const node of def.nodes) {
      if (node.name === undefined) continue
      const i = node.id
      if (node.kind === "unit" && this.scale < 0.55 && i !== this.hover) continue
      const hovered = i === this.hover
      ctx.font = `${hovered ? "600 " : ""}${11 * px}px system-ui, -apple-system, "Segoe UI", sans-serif`
      let x = layout.x[i]
      let y = layout.y[i]
      const r = this.radius[i]
      if (node.kind === "sensor") {
        ctx.textAlign = "right"
        x -= r + 7 * px
      } else if (node.kind === "actuator") {
        ctx.textAlign = "left"
        x += r * 1.2 + 7 * px
      } else {
        ctx.textAlign = "center"
        y += r + 12 * px
      }
      ctx.globalAlpha = this.isDimmed(i) ? 0.4 : 1
      ctx.lineWidth = 3 * px
      ctx.strokeStyle = SURFACE
      ctx.strokeText(node.name, x, y)
      ctx.fillStyle = hovered ? INK : INK_SECONDARY
      ctx.fillText(node.name, x, y)
    }
    ctx.globalAlpha = 1
  }

  private isDimmed(i: number): boolean {
    return this.hover >= 0 && i !== this.hover && this.neighbours[i] === 0
  }

  // -------------------------------------------------------------------------------------------
  // Pointer
  // -------------------------------------------------------------------------------------------

  private worldAt(clientX: number, clientY: number): [number, number, number, number] {
    const rect = this.canvas.getBoundingClientRect()
    const sx = clientX - rect.left
    const sy = clientY - rect.top
    return [(sx - this.ox) / this.scale, (sy - this.oy) / this.scale, sx, sy]
  }

  private hit(wx: number, wy: number): number {
    const { x, y } = this.layout
    let best = -1
    let bestDistance = Infinity
    for (let i = 0; i < this.def.nodes.length; i++) {
      const reach = this.radius[i] * 1.2 + 5 / this.scale
      const d = Math.hypot(x[i] - wx, y[i] - wy)
      if (d < reach && d < bestDistance) (best = i, (bestDistance = d))
    }
    return best
  }

  private setHover(i: number): void {
    if (i === this.hover) return
    this.hover = i
    this.neighbours.fill(0)
    if (i >= 0) {
      for (const e of this.layout.edges) {
        if (e.from === i) this.neighbours[e.to] = 1
        if (e.to === i) this.neighbours[e.from] = 1
      }
    }
    this.canvas.style.cursor = i >= 0 ? "grab" : "default"
    this.notifyHover()
  }

  private notifyHover(): void {
    const callback = this.options.onHover
    if (!callback) return
    if (this.hover < 0) return callback(null, this.pointer.x, this.pointer.y)
    const node = this.def.nodes[this.hover]
    const value = this.frame.values[node.id]
    const before = this.frame.prev[node.id]
    const info: HoverInfo = { id: node.id, path: node.path, kind: node.kind, group: node.group, polarity: node.polarity, value, prev: before, delta: value - before }
    callback(node.name === undefined ? info : { ...info, name: node.name }, this.pointer.x, this.pointer.y)
  }

  private attach(): void {
    const { canvas } = this
    canvas.style.touchAction = "none"
    const on = <K extends keyof HTMLElementEventMap>(type: K, handler: (e: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions) => {
      canvas.addEventListener(type, handler, options)
      this.cleanups.push(() => canvas.removeEventListener(type, handler))
    }

    on("pointerdown", (e) => {
      if (e.button !== 0) return
      const [wx, wy, sx, sy] = this.worldAt(e.clientX, e.clientY)
      const id = this.hit(wx, wy)
      canvas.setPointerCapture(e.pointerId)
      if (id >= 0) {
        this.layout.grab(id, wx, wy)
        canvas.style.cursor = "grabbing"
      } else this.pan = { x: sx, y: sy, ox: this.ox, oy: this.oy }
    })
    on("pointermove", (e) => {
      this.pointer = { x: e.clientX, y: e.clientY }
      const [wx, wy, sx, sy] = this.worldAt(e.clientX, e.clientY)
      if (this.layout.grabbedNode >= 0) {
        this.layout.grab(this.layout.grabbedNode, wx, wy)
        this.setHover(this.layout.grabbedNode)
        this.notifyHover()
      } else if (this.pan) {
        this.ox = this.pan.ox + (sx - this.pan.x)
        this.oy = this.pan.oy + (sy - this.pan.y)
      } else {
        this.setHover(this.hit(wx, wy))
        this.notifyHover()
      }
    })
    const release = () => {
      this.layout.release()
      this.pan = null
      this.canvas.style.cursor = this.hover >= 0 ? "grab" : "default"
    }
    on("pointerup", release)
    on("pointercancel", release)
    on("pointerleave", () => {
      if (this.layout.grabbedNode < 0) this.setHover(-1)
    })
    on("dblclick", () => this.fit())
    on(
      "wheel",
      (e) => {
        e.preventDefault()
        const [wx, wy, sx, sy] = this.worldAt(e.clientX, e.clientY)
        this.scale = Math.max(0.2, Math.min(4, this.scale * Math.exp(-e.deltaY * 0.0015)))
        this.ox = sx - wx * this.scale
        this.oy = sy - wy * this.scale
      },
      { passive: false },
    )

    const observer = new ResizeObserver(() => this.resize())
    observer.observe(canvas)
    this.cleanups.push(() => observer.disconnect())
  }
}
