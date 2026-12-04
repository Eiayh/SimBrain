// A force-directed layout for a brain definition: nodes repel, edges are springs, nodes in a group are
// drawn toward their group's centre, and the interface is pinned (sensors to the left, actuators to the
// right) by soft springs on x only, so pinned nodes still spread vertically and wobble when pulled.
// Dynamics are deliberately underdamped so the graph feels like jelly. Pure arithmetic, no DOM.

import { analyse } from "../analysis.ts"
import type { BrainDef } from "../types.ts"

export type LayoutOptions = {
  /** Distance between the sensor column and the actuator column. Default: sized from the network's depth. */
  width: number
  /** Initial vertical spread. */
  height: number
  /** Strength of the inverse-square push between every pair of nodes. */
  repulsion: number
  /** Rest length of an edge spring. */
  springLength: number
  /** Stiffness of an edge spring (scaled by edge weight; delayed edges are softer). */
  springStrength: number
  /** Pull of each group (and its ancestors) on its members, toward the group's centre. */
  groupPull: number
  /** Push that keeps sibling groups from overlapping: strength per unit of overlap between their halos. */
  groupRepel: number
  /** Weak pull of every node toward the origin. */
  gravity: number
  /** Stiffness of the pin that holds sensors and actuators to their columns. */
  pinStrength: number
  /** Stiffness of the spring that ties a grabbed node to the pointer. */
  grabStrength: number
  /** Fraction of velocity kept each step. Lower is stiffer, higher is wobblier. */
  damping: number
  maxSpeed: number
  /** Barnes-Hut opening angle: larger is faster and rougher. */
  theta: number
  seed: number
}

export const defaultLayoutOptions = (nodeCount: number): LayoutOptions => ({
  width: 380 + 80 * Math.sqrt(nodeCount),
  height: 260 + 50 * Math.sqrt(nodeCount),
  repulsion: 2200,
  springLength: 52,
  springStrength: 0.07,
  groupPull: 0.06,
  groupRepel: 0.06,
  gravity: 0.004,
  pinStrength: 0.4,
  grabStrength: 0.25,
  damping: 0.86,
  maxSpeed: 14,
  theta: 0.8,
  seed: 1,
})

/** Halo padding around a group's members, shared with the renderer so the drawn halo is the one the layout separates. */
export const HALO_PAD = 16
export const HALO_PAD_PER_LEVEL = 9

export type LayoutEdge = { readonly from: number; readonly to: number; readonly weight: number; readonly delayed: boolean }

export type LayoutGroup = {
  readonly path: string
  readonly name: string
  /** Index of the parent group, or -1 for a top-level group. */
  readonly parent: number
  /** Top-level groups are 0. */
  readonly depth: number
  /** Levels of groups below this one (0 for a group with no subgroups). */
  readonly height: number
  /** Every node in this group or below it. */
  readonly members: readonly number[]
}

export class ForceLayout {
  readonly count: number
  readonly x: Float64Array
  readonly y: Float64Array
  readonly vx: Float64Array
  readonly vy: Float64Array
  readonly mass: Float64Array
  /** For each node, the x it is pinned toward, or NaN when it floats. */
  readonly pinX: Float64Array
  readonly edges: readonly LayoutEdge[]
  readonly groups: readonly LayoutGroup[]
  readonly options: LayoutOptions

  private readonly fx: Float64Array
  private readonly fy: Float64Array
  private readonly groupX: Float64Array
  private readonly groupY: Float64Array
  /** Each group's halo radius as drawn: its members' reach plus padding. */
  private readonly groupRadius: Float64Array
  /** For each node, the indices of its group and all ancestor groups. */
  private readonly chains: readonly (readonly number[])[]
  private grabbed = -1
  private grabX = 0
  private grabY = 0

  constructor(def: BrainDef, options: Partial<LayoutOptions> = {}) {
    const count = def.nodes.length
    this.count = count

    // Dependency depth of each node, used for the starting layout and to size the columns.
    const level = new Array<number>(count).fill(0)
    for (const id of analyse(def).order) {
      const node = def.nodes[id]
      if (node.kind === "sensor") continue
      for (const e of node.inputs) if (!e.delayed) level[id] = Math.max(level[id], level[e.from] + 1)
    }
    const maxLevel = Math.max(1, ...level)

    const defaults = defaultLayoutOptions(count)
    this.options = { ...defaults, width: Math.max(300, 40 * maxLevel + 22 * Math.sqrt(count)), ...options }
    const { width, height, seed } = this.options

    const edges: LayoutEdge[] = []
    for (const node of def.nodes) {
      if (node.kind === "sensor") continue
      for (const edge of node.inputs) edges.push({ from: edge.from, to: node.id, weight: edge.weight, delayed: edge.delayed })
    }
    this.edges = edges

    const degree = new Array<number>(count).fill(0)
    for (const e of edges) if (e.from !== e.to) (degree[e.from]++, degree[e.to]++)
    // Heavier hubs move more slowly, which also keeps stiff hubs numerically stable.
    this.mass = Float64Array.from(degree, (d) => 1 + d / 2)

    // Groups, with their ancestors and members.
    const index = new Map(def.groups.map((g, i) => [g.path, i]))
    const parents = def.groups.map((g) => index.get(g.parent) ?? -1)
    const depth = parents.map((_, i) => {
      let d = 0
      for (let p = parents[i]; p !== -1; p = parents[p]) d++
      return d
    })
    const members: number[][] = def.groups.map(() => [])
    const chains: number[][] = def.nodes.map((node) => {
      const chain: number[] = []
      for (let g = index.get(node.group) ?? -1; g !== -1; g = parents[g]) {
        chain.push(g)
        members[g].push(node.id)
      }
      return chain
    })
    const height_ = def.groups.map(() => 0)
    for (let i = 0; i < def.groups.length; i++) {
      let h = 0
      for (let p = parents[i]; p !== -1; p = parents[p]) height_[p] = Math.max(height_[p], ++h)
    }
    this.chains = chains
    this.groups = def.groups.map((g, i) => ({ path: g.path, name: g.name, parent: parents[i], depth: depth[i], height: height_[i], members: members[i] }))

    // Initial positions: sensors and actuators on their columns, everything else spread by dependency depth.
    const random = mulberry32(seed)
    const sensors = def.nodes.filter((n) => n.kind === "sensor")
    const actuators = def.nodes.filter((n) => n.kind === "actuator")

    this.x = new Float64Array(count)
    this.y = new Float64Array(count)
    this.vx = new Float64Array(count)
    this.vy = new Float64Array(count)
    this.fx = new Float64Array(count)
    this.fy = new Float64Array(count)
    this.groupX = new Float64Array(this.groups.length)
    this.groupY = new Float64Array(this.groups.length)
    this.groupRadius = new Float64Array(this.groups.length)
    this.pinX = new Float64Array(count).fill(Number.NaN)

    const spread = (list: readonly { id: number }[], column: number) => {
      list.forEach((node, i) => {
        this.pinX[node.id] = column
        this.x[node.id] = column
        this.y[node.id] = ((i + 0.5) / list.length - 0.5) * height
      })
    }
    for (const node of def.nodes) {
      if (node.kind === "sensor") continue
      if (node.kind === "actuator") continue
      this.x[node.id] = (-0.5 + (level[node.id] / (maxLevel + 1) + 0.5 / (maxLevel + 1))) * width * 0.9 + (random() - 0.5) * 40
      this.y[node.id] = (random() - 0.5) * height * 0.9
    }
    spread(sensors, -width / 2)
    spread(actuators, width / 2)
  }

  /** Advances the physics by one fixed step. */
  step(): void {
    const { count, x, y, vx, vy, fx, fy, mass, options } = this
    fx.fill(0)
    fy.fill(0)

    repulsion(x, y, options.repulsion, options.theta, fx, fy)

    for (const e of this.edges) {
      if (e.from === e.to) continue
      const dx = x[e.to] - x[e.from]
      const dy = y[e.to] - y[e.from]
      const d = Math.sqrt(dx * dx + dy * dy) || 1e-6
      const strength = options.springStrength * Math.min(1.5, 0.5 + Math.abs(e.weight)) * (e.delayed ? 0.6 : 1)
      const f = (strength * (d - options.springLength)) / d
      fx[e.from] += dx * f
      fy[e.from] += dy * f
      fx[e.to] -= dx * f
      fy[e.to] -= dy * f
    }

    // Each group draws its members toward its centre; sibling groups whose halos overlap are pushed apart.
    const groups = this.groups
    const gx = this.groupX
    const gy = this.groupY
    const gr = this.groupRadius
    groups.forEach((group, g) => {
      const members = group.members
      let cx = 0
      let cy = 0
      for (const id of members) (cx += x[id], cy += y[id])
      cx /= members.length || 1
      cy /= members.length || 1
      let reach = 0
      for (const id of members) {
        reach = Math.max(reach, Math.hypot(x[id] - cx, y[id] - cy))
        fx[id] += options.groupPull * (cx - x[id])
        fy[id] += options.groupPull * (cy - y[id])
      }
      gx[g] = cx
      gy[g] = cy
      gr[g] = reach + HALO_PAD + HALO_PAD_PER_LEVEL * group.height
    })
    for (let a = 0; a < groups.length; a++) {
      for (let b = a + 1; b < groups.length; b++) {
        if (groups[a].parent !== groups[b].parent) continue
        const dx = gx[b] - gx[a]
        const dy = gy[b] - gy[a]
        const d = Math.hypot(dx, dy) || 1e-6
        const overlap = gr[a] + gr[b] - d
        if (overlap <= 0) continue
        const f = (options.groupRepel * overlap) / d
        for (const id of groups[a].members) (fx[id] -= dx * f, fy[id] -= dy * f)
        for (const id of groups[b].members) (fx[id] += dx * f, fy[id] += dy * f)
      }
    }

    for (let i = 0; i < count; i++) {
      fx[i] -= options.gravity * x[i]
      fy[i] -= options.gravity * y[i]
      if (!Number.isNaN(this.pinX[i])) fx[i] += options.pinStrength * (this.pinX[i] - x[i])
    }

    if (this.grabbed >= 0) {
      fx[this.grabbed] += options.grabStrength * (this.grabX - x[this.grabbed])
      fy[this.grabbed] += options.grabStrength * (this.grabY - y[this.grabbed])
    }

    for (let i = 0; i < count; i++) {
      let nx = (vx[i] + fx[i] / mass[i]) * options.damping
      let ny = (vy[i] + fy[i] / mass[i]) * options.damping
      const speed = Math.hypot(nx, ny)
      if (speed > options.maxSpeed) {
        nx *= options.maxSpeed / speed
        ny *= options.maxSpeed / speed
      }
      vx[i] = nx
      vy[i] = ny
      x[i] += nx
      y[i] += ny
    }
  }

  /** Mean kinetic energy per node: near zero once the layout has settled. */
  energy(): number {
    let sum = 0
    for (let i = 0; i < this.count; i++) sum += this.vx[i] * this.vx[i] + this.vy[i] * this.vy[i]
    return this.count === 0 ? 0 : sum / this.count
  }

  /** Ties a node to a point with a spring; the node follows with lag and wobble. Call again to move the point. */
  grab(node: number, x: number, y: number): void {
    this.grabbed = node
    this.grabX = x
    this.grabY = y
  }

  release(): void {
    this.grabbed = -1
  }

  get grabbedNode(): number {
    return this.grabbed
  }

  /** Adds to a node's velocity, for a small shiver. */
  nudge(node: number, dx: number, dy: number): void {
    this.vx[node] += dx
    this.vy[node] += dy
  }

  /** A group's current halo: centre and radius. Valid after at least one `step()`. */
  halo(group: number): { x: number; y: number; radius: number } {
    return { x: this.groupX[group], y: this.groupY[group], radius: this.groupRadius[group] }
  }

  bounds(): { minX: number; minY: number; maxX: number; maxY: number } {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (let i = 0; i < this.count; i++) {
      minX = Math.min(minX, this.x[i])
      maxX = Math.max(maxX, this.x[i])
      minY = Math.min(minY, this.y[i])
      maxY = Math.max(maxY, this.y[i])
    }
    return this.count === 0 ? { minX: 0, minY: 0, maxX: 0, maxY: 0 } : { minX, minY, maxX, maxY }
  }
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ---------------------------------------------------------------------------------------------
// Repulsion: Barnes-Hut quadtree, with a brute-force version for comparison
// ---------------------------------------------------------------------------------------------

type Cell = { x0: number; y0: number; size: number; count: number; sx: number; sy: number; kids: (Cell | null)[] | null; body: number }

const MAX_DEPTH = 28
/** Distances below this are treated as this far apart, so very close nodes do not get an enormous push. */
const SOFT_DISTANCE_SQ = 25

const newCell = (x0: number, y0: number, size: number): Cell => ({ x0, y0, size, count: 0, sx: 0, sy: 0, kids: null, body: -1 })

function insert(cell: Cell, i: number, xs: Float64Array, ys: Float64Array, depth: number): void {
  const px = xs[i]
  const py = ys[i]
  if (cell.count === 0) {
    cell.count = 1
    cell.sx = px
    cell.sy = py
    cell.body = i
    return
  }
  cell.count++
  cell.sx += px
  cell.sy += py
  if (cell.kids === null) {
    if (depth >= MAX_DEPTH) return // coincident points: keep them aggregated in this leaf
    cell.kids = [null, null, null, null]
    const old = cell.body
    cell.body = -1
    place(cell, old, xs, ys, depth)
  }
  place(cell, i, xs, ys, depth)
}

function place(cell: Cell, i: number, xs: Float64Array, ys: Float64Array, depth: number): void {
  const half = cell.size / 2
  const qx = xs[i] >= cell.x0 + half ? 1 : 0
  const qy = ys[i] >= cell.y0 + half ? 1 : 0
  const slot = qy * 2 + qx
  const kids = cell.kids as (Cell | null)[]
  const kid = kids[slot] ?? (kids[slot] = newCell(cell.x0 + qx * half, cell.y0 + qy * half, half))
  insert(kid, i, xs, ys, depth + 1)
}

/** Adds the push of every other node on every node into `fx` and `fy`. */
export function repulsion(xs: Float64Array, ys: Float64Array, strength: number, theta: number, fx: Float64Array, fy: Float64Array): void {
  const n = xs.length
  if (n < 2) return
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i < n; i++) {
    minX = Math.min(minX, xs[i])
    maxX = Math.max(maxX, xs[i])
    minY = Math.min(minY, ys[i])
    maxY = Math.max(maxY, ys[i])
  }
  const root = newCell(minX, minY, Math.max(maxX - minX, maxY - minY) + 1)
  for (let i = 0; i < n; i++) insert(root, i, xs, ys, 0)

  const thetaSq = theta * theta
  const visit = (cell: Cell, i: number): void => {
    if (cell.count === 0) return
    let count = cell.count
    const dxc = xs[i] - cell.sx / count
    const dyc = ys[i] - cell.sy / count
    const dSq = dxc * dxc + dyc * dyc

    if (cell.kids !== null) {
      if (cell.size * cell.size >= thetaSq * dSq) {
        for (const kid of cell.kids) if (kid) visit(kid, i)
        return
      }
    } else if (cell.body === i) {
      if (count === 1) return
      count-- // an aggregated leaf that includes this node
    }
    push(i, dxc, dyc, dSq, count)
  }
  const push = (i: number, dx: number, dy: number, dSq: number, count: number): void => {
    if (dSq < 1e-9) {
      // Coincident: separate along a direction that depends on the node, so the pair does not stay stuck.
      const angle = i * 2.399963
      dx = Math.cos(angle)
      dy = Math.sin(angle)
      dSq = 1
    }
    const f = (strength * count) / Math.max(dSq, SOFT_DISTANCE_SQ) / Math.sqrt(dSq)
    fx[i] += dx * f
    fy[i] += dy * f
  }
  for (let i = 0; i < n; i++) visit(root, i)
}

/** Reference O(n^2) version of `repulsion`, for tests. */
export function bruteRepulsion(xs: Float64Array, ys: Float64Array, strength: number, fx: Float64Array, fy: Float64Array): void {
  const n = xs.length
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue
      let dx = xs[i] - xs[j]
      let dy = ys[i] - ys[j]
      let dSq = dx * dx + dy * dy
      if (dSq < 1e-9) {
        const angle = i * 2.399963
        dx = Math.cos(angle)
        dy = Math.sin(angle)
        dSq = 1
      }
      const f = strength / Math.max(dSq, SOFT_DISTANCE_SQ) / Math.sqrt(dSq)
      fx[i] += dx * f
      fy[i] += dy * f
    }
  }
}
