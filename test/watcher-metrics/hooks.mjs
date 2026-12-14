// Import first in every test file: later imports go through loader.mjs.
// In-thread hooks where Node has them (22.15, 23.5 and later, such as the
// image's Node 26), otherwise the hooks thread that Node 20.6 and later have.
import * as nodeModule from "node:module"

if (typeof nodeModule.registerHooks === "function") {
	const { resolve, load } = await import("./loader.mjs")
	nodeModule.registerHooks({ resolve, load })
} else {
	nodeModule.register("./loader.mjs", import.meta.url)
}
