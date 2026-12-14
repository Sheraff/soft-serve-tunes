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
	prisma: async () => null,
}

export async function createTrack(path) {
	calls.push("createTrack")
	return answers.createTrack(path)
}

export const prisma = new Proxy({}, {
	get: (_, model) => new Proxy({}, {
		get: (_, method) => async (...args) => {
			calls.push(`prisma.${String(model)}.${String(method)}`)
			return answers.prisma(String(model), String(method), args)
		},
	}),
})

export const socketServer = {
	emit() {
		calls.push("socketServer.emit")
	},
}

/** Every watcher the app created, oldest first. Emit "ready" or "error" on them. */
export const watchers = []

export const chokidar = {
	watch() {
		calls.push("chokidar.watch")
		const watcher = new EventEmitter()
		watcher.close = async () => {
			calls.push("watcher.close")
		}
		watchers.push(watcher)
		return watcher
	},
}
