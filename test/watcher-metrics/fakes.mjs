// In-memory stand-ins for the modules hooks.mjs replaces. Every call is
// recorded in `calls`, so a test can prove what did, or did not, happen.
import { EventEmitter } from "node:events"

export const calls = []

export const env = {
	NEXT_PUBLIC_MUSIC_LIBRARY_FOLDER: "/nonexistent-test-library",
	METRICS_PORT: undefined,
	METRICS_HOST: undefined,
}

/** What the fakes answer. Tests replace these functions. */
export const answers = {
	createTrack: async () => true,
	/** Called as (model, method, args), and as ("$transaction", "call", [operations]). */
	prisma: async () => null,
}

export async function createTrack(path) {
	calls.push("createTrack")
	return answers.createTrack(path)
}

export const prisma = new Proxy({}, {
	get: (_, model) => model === "$transaction" ? async (operations) => {
		calls.push("prisma.$transaction")
		return answers.prisma("$transaction", "call", [operations])
	} : new Proxy({}, {
		get: (_, method) => async (...args) => {
			calls.push(`prisma.${String(model)}.${String(method)}`)
			return answers.prisma(String(model), String(method), args)
		},
	}),
})

export const socketServer = {
	emit(event) {
		calls.push(`socketServer.emit ${event}`)
	},
}

/** Every watcher the app created, oldest first. Emit "ready" or "error" on them. */
export const watchers = []

export const chokidar = {
	watch() {
		calls.push("chokidar.watch")
		const watcher = new EventEmitter()
		// like chokidar 3, closing drops every listener at once, before it resolves
		watcher.close = async () => {
			calls.push("watcher.close")
			watcher.removeAllListeners()
		}
		watchers.push(watcher)
		return watcher
	},
}
