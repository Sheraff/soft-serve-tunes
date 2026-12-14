// Module hooks for the tests. They load the app's TypeScript through the
// project's own `typescript` (transpiled only, types are not checked here) and
// the `baseUrl` imports of tsconfig.json ("server/...", "utils/..."). Modules
// that would read the environment, the database, the music library or open the
// WebSocket port are replaced by the fakes in fakes.mjs.
//
// The same two functions serve both hook APIs: in-thread `registerHooks`,
// where `nextResolve` and `nextLoad` return values, and `register` on Node 20,
// where they return promises. Neither function awaits, so both work.
import { readFileSync, statSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"

const ts = createRequire(import.meta.url)("typescript")
const src = new URL("../../src/", import.meta.url)
const fakes = JSON.stringify(new URL("./fakes.mjs", import.meta.url).href)

const FAKES = {
	"env/server.mjs": `export { env } from ${fakes}`,
	"server/db/client": `export { prisma } from ${fakes}`,
	"server/db/createTrack": `export { createTrack as default } from ${fakes}`,
	"utils/typedWs/server": `export { socketServer } from ${fakes}`,
	"chokidar": `export { chokidar as default } from ${fakes}`,
}

function isFile(url) {
	try {
		return statSync(fileURLToPath(url)).isFile()
	} catch {
		return false
	}
}

export function resolve(specifier, context, nextResolve) {
	if (Object.hasOwn(FAKES, specifier)) return { url: `fake:${specifier}`, shortCircuit: true }
	if (/^(env|server|utils)\//.test(specifier)) {
		for (const extension of ["", ".ts"]) {
			const url = new URL(specifier + extension, src)
			if (isFile(url)) return { url: url.href, shortCircuit: true }
		}
	}
	return nextResolve(specifier, context)
}

export function load(url, context, nextLoad) {
	if (url.startsWith("fake:")) return { format: "module", source: FAKES[url.slice(5)], shortCircuit: true }
	if (url.startsWith("file:") && new URL(url).pathname.endsWith(".ts")) {
		const fileName = fileURLToPath(url)
		const { outputText } = ts.transpileModule(readFileSync(fileName, "utf8"), {
			fileName,
			compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
		})
		return { format: "module", source: outputText, shortCircuit: true }
	}
	return nextLoad(url, context)
}
