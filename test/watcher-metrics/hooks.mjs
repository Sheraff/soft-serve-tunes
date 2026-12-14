// Loads the app's TypeScript with Node's type stripping (Node 23.6 or later)
// and the `baseUrl` imports of tsconfig.json ("server/...", "utils/...").
// Modules that would read the environment, the database, the music library
// or open the WebSocket port are replaced by the fakes in fakes.mjs.
import { registerHooks } from "node:module"
import { statSync } from "node:fs"
import { fileURLToPath } from "node:url"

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

registerHooks({
	resolve(specifier, context, nextResolve) {
		if (Object.hasOwn(FAKES, specifier)) return { url: `fake:${specifier}`, shortCircuit: true }
		if (/^(env|server|utils)\//.test(specifier)) {
			for (const extension of ["", ".ts"]) {
				const url = new URL(specifier + extension, src)
				if (isFile(url)) return { url: url.href, shortCircuit: true }
			}
		}
		return nextResolve(specifier, context)
	},
	load(url, context, nextLoad) {
		if (url.startsWith("fake:")) return { format: "module", source: FAKES[url.slice(5)], shortCircuit: true }
		return nextLoad(url, context)
	},
})
