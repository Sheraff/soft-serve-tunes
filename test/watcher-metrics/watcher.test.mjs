// Drives the real watcher with fakes: no file, library, database or socket is
// touched. Values are read through the real listener, as a scraper would.
import { test, after, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { createServer, get } from "node:http"
import { once } from "node:events"
import "./hooks.mjs"
import { parseExposition, valueOf } from "./exposition.mjs"
import * as fakes from "./fakes.mjs"

const probe = createServer().listen(0, "127.0.0.1")
await once(probe, "listening")
fakes.env.METRICS_PORT = String(probe.address().port)
await new Promise((resolve) => probe.close(resolve))

const { fileWatcher } = await import("server/persistent/watcher")
const { stopMetricsServer } = await import("server/persistent/metrics")
// the listener the watcher module started
const server = globalThis.watcherMetricsServer
if (!server.listening) await once(server, "listening")

after(async () => {
	clearTimeout(fileWatcher.cleanupTimeoutId)
	for (const entry of fileWatcher.pending.values()) clearTimeout(entry.timeout)
	await stopMetricsServer()
})

beforeEach((t) => {
	// the watcher's own error logs; the tests read the values from the endpoint
	t.mock.method(console, "error", () => {})
	t.mock.method(console, "warn", () => {})
	t.mock.method(console, "log", () => {})
	fakes.answers.createTrack = async () => true
	fakes.answers.prisma = async () => null
})

function scrape() {
	return new Promise((resolve, reject) => {
		get({ host: "127.0.0.1", port: server.address().port, path: "/metrics", agent: false }, (res) => {
			let body = ""
			res.setEncoding("utf8")
			res.on("data", (chunk) => (body += chunk))
			res.on("end", () => resolve(parseExposition(body)))
		}).on("error", reject)
	})
}

const RESULTS = ["success", "failure", "unconfirmed"]

/** One scrape. Every scrape serves the three results, and the histogram counts their sum. */
async function read() {
	const samples = await scrape()
	const processed = samples.filter((s) => s.family === "watcher_processed_total")
	assert.deepEqual(processed.map((s) => s.labels.result), RESULTS, "the three results, every scrape")
	const values = {
		pending: valueOf(samples, "watcher_pending_changes"),
		backlog: valueOf(samples, "watcher_backlog"),
		success: valueOf(samples, "watcher_processed_total", { result: "success" }),
		failure: valueOf(samples, "watcher_processed_total", { result: "failure" }),
		unconfirmed: valueOf(samples, "watcher_processed_total", { result: "unconfirmed" }),
		count: valueOf(samples, "watcher_processing_duration_seconds_count"),
		state: samples.filter((s) => s.name === "watcher_state" && s.value === 1).map((s) => s.labels.state),
	}
	assert.equal(values.count, values.success + values.failure + values.unconfirmed, "each attempt once in the histogram")
	return values
}

/** Counter changes between two reads, as [success, failure, unconfirmed, histogram count]. */
const delta = (before, now) => [now.success - before.success, now.failure - before.failure, now.unconfirmed - before.unconfirmed, now.count - before.count]

function deferred() {
	let resolve, reject
	const promise = new Promise((res, rej) => ((resolve = res), (reject = rej)))
	return { promise, resolve, reject }
}

const tick = () => new Promise((resolve) => setImmediate(resolve))
const stats = (ino) => ({ ino })
const prismaError = (code) => Object.assign(new Error(code), { code })

/** Runs the queued change for `ino` as the debounce timer would, and returns its one result and the fake calls it made. */
async function attempt(ino) {
	const before = await read()
	const from = fakes.calls.length
	await fileWatcher.enqueueResolve(String(ino))
	const now = await read()
	assert.equal(now.backlog, 0)
	const changes = delta(before, now)
	assert.equal(changes[3], 1, "one attempt in the histogram")
	assert.equal(changes.slice(0, 3).reduce((a, b) => a + b), 1, "one result")
	return { result: RESULTS[changes.indexOf(1)], calls: fakes.calls.slice(from) }
}

async function addition(ino, answer) {
	fakes.answers.createTrack = answer
	await fileWatcher.onAdd(`/nonexistent-test-library/${ino}.flac`, stats(ino))
	return attempt(ino)
}

async function removal(ino, answer) {
	fakes.answers.prisma = answer
	fileWatcher.scheduleUnlinkFile({ ino: BigInt(ino), path: `${ino}.flac` })
	return attempt(ino)
}

async function move(ino, answer) {
	fakes.answers.prisma = answer
	fileWatcher.scheduleUnlinkFile({ ino: BigInt(ino), path: `${ino}.flac` })
	await fileWatcher.onAdd(`/nonexistent-test-library/moved/${ino}.flac`, stats(ino))
	return attempt(ino)
}

/** The rows a removal reads and writes, as the database would answer. */
function removalAnswers({ file = { trackId: "t1", id: "f1" }, track = { id: "t1", name: "x", albumId: null, artistId: null, userData: null, playlistEntries: [] }, transaction = async () => [] } = {}) {
	return async (model, method) => {
		if (model === "file" && method === "delete") return typeof file === "function" ? file() : file
		if (model === "track" && method === "findUnique") return track
		if (model === "$transaction") return transaction()
		return null
	}
}

test("lifecycle: starting until the current watcher is ready, error when it reports one, before or after ready", async () => {
	assert.deepEqual((await read()).state, ["starting"])
	const [first] = fakes.watchers
	first.emit("ready")
	assert.deepEqual((await read()).state, ["ready"])
	first.emit("error", new Error("EACCES"))
	assert.deepEqual((await read()).state, ["error"])

	// a restart, as an upload's wake-up signal does, clears it
	const restarted = fileWatcher.init()
	assert.deepEqual((await read()).state, ["starting"])
	assert.equal(first.listenerCount("error") + first.listenerCount("ready"), 0, "closing the replaced watcher drops its listeners")
	await tick()
	const second = fakes.watchers.at(-1)
	assert.notEqual(second, first)
	assert.equal(fileWatcher.watcher, second)

	// an error before ready stays: becoming ready afterwards does not hide it
	second.emit("error", new Error("EMFILE"))
	assert.deepEqual((await read()).state, ["error"])
	second.emit("ready")
	await restarted
	assert.deepEqual((await read()).state, ["error"])

	// only the next restart clears it
	const again = fileWatcher.init()
	assert.deepEqual((await read()).state, ["starting"])
	await tick()
	fakes.watchers.at(-1).emit("ready")
	await again
	assert.deepEqual((await read()).state, ["ready"])
})

test("overlapping restarts: the watcher replaced before it is ready changes nothing", async () => {
	// both wait for the same close, then the first opens a watcher that the second replaces at once
	const first = fileWatcher.init()
	const second = fileWatcher.init()
	assert.deepEqual((await read()).state, ["starting"])
	await tick()
	const [orphan, current] = fakes.watchers.slice(-2)
	assert.equal(fileWatcher.watcher, current)
	assert.ok(orphan.listenerCount("error") > 0, "never closed: only the guard stops its events")
	orphan.emit("error", new Error("late"))
	orphan.emit("ready")
	await first
	assert.deepEqual((await read()).state, ["starting"])
	current.emit("ready")
	await second
	assert.deepEqual((await read()).state, ["ready"])
	orphan.emit("error", new Error("later"))
	assert.deepEqual((await read()).state, ["ready"])
})

test("pending counts debounced files once per inode; backlog includes the one in progress", async () => {
	const before = await read()
	assert.equal(before.pending, 0)
	assert.equal(before.backlog, 0)

	await fileWatcher.onAdd("/nonexistent-test-library/a.flac", stats(101))
	await fileWatcher.onAdd("/nonexistent-test-library/a-renamed.flac", stats(101))
	fileWatcher.scheduleUnlinkFile({ ino: 102n, path: "b.flac" })
	await fileWatcher.onAdd("/nonexistent-test-library/c.flac", stats(103))
	assert.equal((await read()).pending, 3)

	const adding = deferred()
	fakes.answers.createTrack = () => adding.promise
	fakes.answers.prisma = removalAnswers()
	// what the debounce timer does when it fires
	const draining = fileWatcher.enqueueResolve("101")
	let now = await read()
	assert.deepEqual([now.pending, now.backlog], [2, 1])
	assert.deepEqual(delta(before, now), [0, 0, 0, 0], "nothing counts before it finishes")

	fileWatcher.enqueueResolve("102")
	fileWatcher.enqueueResolve("103")
	now = await read()
	assert.deepEqual([now.pending, now.backlog], [0, 3])
	assert.deepEqual(delta(before, now), [0, 0, 0, 0])

	adding.resolve({ id: "track" })
	await draining
	now = await read()
	assert.deepEqual([now.pending, now.backlog], [0, 0])
	assert.deepEqual(delta(before, now), [3, 0, 0, 3])
})

test("additions: a track or true is a success, false or any other return is unconfirmed, a throw is a failure", async () => {
	const cases = [
		[{ id: "new-track" }, "success"],
		[true, "success"],
		[false, "unconfirmed"],
		[undefined, "unconfirmed"],
		[null, "unconfirmed"],
		[1, "unconfirmed"],
		["created", "unconfirmed"],
	]
	let ino = 200
	for (const [answer, expected] of cases) {
		const { result, calls } = await addition(++ino, async () => answer)
		assert.equal(result, expected, `createTrack returned ${JSON.stringify(answer)}`)
		assert.deepEqual(calls, ["createTrack"])
	}
	const thrown = await addition(++ino, async () => {
		throw new Error("database unreachable")
	})
	assert.deepEqual(thrown, { result: "failure", calls: ["createTrack"] })
})

test("moves: a saved path is a success, a failed update is a failure", async () => {
	assert.deepEqual(await move(301, async () => ({ id: "f1" })), { result: "success", calls: ["prisma.file.update"] })
	const failed = await move(302, async (model, method) => {
		if (model === "file" && method === "update") throw prismaError("P2025")
		return null
	})
	assert.deepEqual(failed, { result: "failure", calls: ["prisma.file.update"] })
})

test("removals: success only when the file and its track are gone, a throw at any step is a failure", async () => {
	assert.deepEqual(await removal(401, removalAnswers()), {
		result: "success",
		calls: ["prisma.file.delete", "prisma.track.findUnique", "prisma.track.delete", "prisma.$transaction", "socketServer.emit remove"],
	})
	// the file row is deleted but its track is already gone: logged, not confirmed
	assert.deepEqual(await removal(402, removalAnswers({ track: null })), {
		result: "unconfirmed",
		calls: ["prisma.file.delete", "prisma.track.findUnique"],
	})
	// a row without a track
	assert.deepEqual(await removal(403, removalAnswers({ file: { trackId: null, id: "f3" } })), {
		result: "unconfirmed",
		calls: ["prisma.file.delete"],
	})
	// partial failure: the file row is deleted, then the track's transaction fails
	assert.deepEqual(await removal(404, removalAnswers({ transaction: async () => { throw new Error("deadlock") } })), {
		result: "failure",
		calls: ["prisma.file.delete", "prisma.track.findUnique", "prisma.track.delete", "prisma.$transaction"],
	})
	// a file row already gone: Prisma throws P2025, which is not retried
	assert.deepEqual(await removal(405, removalAnswers({ file: () => { throw prismaError("P2025") } })), {
		result: "failure",
		calls: ["prisma.file.delete"],
	})
})

test("an entry with neither path is unconfirmed", async () => {
	fileWatcher.pending.set("501", { ino: "501", timeout: setTimeout(() => {}, 60_000) })
	assert.deepEqual(await attempt(501), { result: "unconfirmed", calls: [] })
})

test("a thrown error is one failed attempt and the queue goes on", async () => {
	const before = await read()
	const answers = [
		async () => {
			throw new Error("database unreachable")
		},
		async () => false,
		async () => ({ id: "track" }),
	]
	fakes.answers.createTrack = () => answers.shift()()
	for (const ino of [601, 602, 603]) await fileWatcher.onAdd(`/nonexistent-test-library/${ino}.flac`, stats(ino))
	const from = fakes.calls.length
	const draining = fileWatcher.enqueueResolve("601")
	fileWatcher.enqueueResolve("602")
	fileWatcher.enqueueResolve("603")
	await draining
	const now = await read()
	assert.deepEqual(delta(before, now), [1, 1, 1, 3])
	assert.equal(now.backlog, 0)
	assert.deepEqual(fakes.calls.slice(from), ["createTrack", "createTrack", "createTrack"])
})

test("scrapes only read: no work, no database, no watcher call, no queue change", async () => {
	await fileWatcher.onAdd("/nonexistent-test-library/h.flac", stats(701))
	const calls = fakes.calls.length
	const pending = [...fileWatcher.pending.keys()]
	const backlog = fileWatcher.resolveQueue.length
	const first = await scrape()
	for (let i = 0; i < 5; i++) assert.deepEqual(await scrape(), first)
	assert.equal(fakes.calls.length, calls)
	assert.deepEqual([...fileWatcher.pending.keys()], pending)
	assert.equal(fileWatcher.resolveQueue.length, backlog)
	clearTimeout(fileWatcher.pending.get("701").timeout)
	fileWatcher.pending.delete("701")
})
