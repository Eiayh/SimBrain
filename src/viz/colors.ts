// Colour for the brain view. One scale encodes activation for every node: a neutral at 0, a warm arm for
// positive values and a cool arm for negative ones, interpolated in OKLab so lightness rises evenly with
// magnitude on the dark surface. Unipolar nodes only ever use the warm arm, so 0 means the same neutral for
// both kinds and only bipolar nodes can go cool (inhibited).

export type Rgb = readonly [r: number, g: number, b: number]

/** Dark-surface values from the data-viz reference palette (diverging blue<->red, neutral gray midpoint). */
export const SURFACE = "#191919"
export const PAGE = "#0b0b0b"
export const NEUTRAL = "#383838"
export const WARM = "#eb6263"
export const COOL = "#338ced"
export const INK = "#efefef"
export const INK_SECONDARY = "#9c9c9c"
export const HAIRLINE = "#303030"
export const BASELINE = "#474747"

export const hexToRgb = (hex: string): Rgb => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]

const toLinear = (c: number): number => {
  const v = c / 255
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
}
const fromLinear = (l: number): number => {
  const v = l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055
  return Math.round(255 * Math.min(1, Math.max(0, v)))
}

export type Oklab = readonly [L: number, a: number, b: number]

export function toOklab([r, g, b]: Rgb): Oklab {
  const [lr, lg, lb] = [toLinear(r), toLinear(g), toLinear(b)]
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

export function fromOklab([L, a, b]: Oklab): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ]
}

const mix = (from: Oklab, to: Oklab, t: number): Oklab => [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, from[2] + (to[2] - from[2]) * t]

const neutralLab = toOklab(hexToRgb(NEUTRAL))
const warmLab = toOklab(hexToRgb(WARM))
const coolLab = toOklab(hexToRgb(COOL))

/** One entry per whole activation value from -100 to 100. */
const table: Rgb[] = Array.from({ length: 201 }, (_, i) => {
  const value = i - 100
  return fromOklab(mix(neutralLab, value >= 0 ? warmLab : coolLab, Math.abs(value) / 100))
})

/** The colour for an activation value; values outside -100..100 are clamped and NaN reads as 0. */
export function activationRgb(value: number): Rgb {
  const v = Number.isNaN(value) ? 0 : Math.max(-100, Math.min(100, value))
  return table[Math.round(v) + 100]
}

export function activationColor(value: number, alpha = 1): string {
  const [r, g, b] = activationRgb(value)
  return alpha >= 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${alpha})`
}

/** A CSS gradient across a value range, for a legend. `legendGradient(0, 100)` shows the warm arm only. */
export function legendGradient(from = -100, to = 100, stops = 9): string {
  const parts = Array.from({ length: stops }, (_, i) => {
    const t = i / (stops - 1)
    return `${activationColor(from + (to - from) * t)} ${Math.round(t * 100)}%`
  })
  return `linear-gradient(90deg, ${parts.join(", ")})`
}
