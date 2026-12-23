// @ts-check
import { setPriority } from "node:os"
import { UnreadableFile, checkDecoder, describe, loadEncoders } from "./describe.mjs"
import { loadHead } from "./head.mjs"

/*
 * Process that measures one audio file at a time for ./index.ts, which starts
 * and stops it. Its argument is the model folder. Receives `{ path }`, answers
 * `{ features }`, `{ unreadable }` when the file is the problem, or `{ error }`.
 */

const MODEL_FOLDER = process.argv[2] ?? "model/audio-features"
const THREADS = 2

// music that plays and pages that load go first
setPriority(19)

// errors here stop the process, which ./index.ts notices
const [encoders, head] = await Promise.all([
	loadEncoders(MODEL_FOLDER, THREADS),
	loadHead(MODEL_FOLDER),
	checkDecoder(),
])

process.on("message", async (/** @type {{ path: string }} */ { path }) => {
	try {
		const features = head(await describe(encoders, path))
		process.send?.({ features })
	} catch (e) {
		const message = e instanceof Error ? e.message : String(e)
		process.send?.(e instanceof UnreadableFile ? { unreadable: message } : { error: message })
	}
})

// the app is gone
process.on("disconnect", () => process.exit())
