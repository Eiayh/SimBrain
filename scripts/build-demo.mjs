// Bundles the demo into one self-contained page: dist/demo.html.
// Needs esbuild on the PATH (or set ESBUILD to its location).
import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"

mkdirSync("dist", { recursive: true })
execFileSync(process.env.ESBUILD ?? "esbuild", ["demo/main.ts", "--bundle", "--format=iife", "--target=es2022", "--outfile=dist/demo.js", "--loader:.brain=text", "--log-level=warning"], { stdio: "inherit" })

const script = readFileSync("dist/demo.js", "utf8").replaceAll("</script>", "<\\/script>")
const html = readFileSync("demo/index.html", "utf8").replace("<!--SCRIPT-->", () => `<script>${script}</script>`)
writeFileSync("dist/demo.html", html)
console.log(`dist/demo.html (${Math.round(html.length / 1024)} kB)`)
