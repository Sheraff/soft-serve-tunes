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

async function read() {
	const samples = await scrape()
	return {
		pending: valueOf(samples, "watcher_pending_changes"),
		backlog: valueOf(samples, "watcher_backlog"),
		processed: valueOf(samples, "watcher_processed_total"),
		failures: valueOf(samples, "watcher_failures_total"),
		count: valueOf(samples, "watcher_processing_duration_seconds_count"),
		state: samples.filter((s) => s.name === "watcher_state" && s.value === 1).map((s) => s.labels.state),
	}
}

function deferred() {
	let resolve, reject
	const promise = new Promise((res, rej) => ((resolve = res), (reject = rej)))
	return { promise, resolve, reject }
}

const stats = (ino) => ({ ino })

test("lifecycle: starting until the current watcher is ready, error when it reports one", async () => {
	assert.deepEqual((await read()).state, ["starting"])
	const [first] = fakes.watchers
	first.emit("ready")
	assert.deepEqual((await read()).state, ["ready"])
	first.emit("error", new Error("EACCES"))
	assert.deepEqual((await read()).state, ["error"])

	// a restart, as an upload's wake-up signal does
	const restarted = fileWatcher.init()
	assert.deepEqual((await read()).state, ["starting"])
	await new Promise((resolve) => setImmediate(resolve))
	const second = fakes.watchers.at(-1)
	assert.notEqual(second, first)
	first.emit("error", new Error("late"))
	first.emit("ready")
	assert.deepEqual((await read()).state, ["starting"], "the replaced watcher changes nothing")
	second.emit("ready")
	await restarted
	assert.deepEqual((await read()).state, ["ready"])

	// restarted again before that watcher is ready: its late events change nothing
	const again = fileWatcher.init()
	await new Promise((resolve) => setImmediate(resolve))
	const third = fakes.watchers.at(-1)
	assert.notEqual(third, second)
	const fourth = fileWatcher.init()
	await new Promise((resolve) => setImmediate(resolve))
	third.emit("ready")
	third.emit("error", new Error("late"))
	await again
	assert.deepEqual((await read()).state, ["starting"])
	fakes.watchers.at(-1).emit("ready")
	await fourth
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
	// what the debounce timer does when it fires
	const draining = fileWatcher.enqueueResolve("101")
	let now = await read()
	assert.deepEqual([now.pending, now.backlog, now.processed - before.processed], [2, 1, 0])

	fileWatcher.enqueueResolve("102")
	fileWatcher.enqueueResolve("103")
	now = await read()
	assert.deepEqual([now.pending, now.backlog, now.processed - before.processed], [0, 3, 0])

	adding.resolve(true)
	await draining
	now = await read()
	assert.deepEqual([now.pending, now.backlog], [0, 0])
	assert.equal(now.processed - before.processed, 3)
	assert.equal(now.failures - before.failures, 0)
	assert.equal(now.count - before.count, 3)
})

test("a thrown error is one failed attempt and the queue goes on", async () => {
	const before = await read()
	fakes.answers.createTrack = async () => {
		throw new Error("database unreachable")
	}
	await fileWatcher.onAdd("/nonexistent-test-library/d.flac", stats(201))
	await fileWatcher.enqueueResolve("201")
	let now = await read()
	assert.equal(now.processed - before.processed, 1)
	assert.equal(now.failures - before.failures, 1)
	assert.equal(now.count - before.count, 1)
	assert.equal(now.backlog, 0)

	// a move whose database update fails, then an addition that works
	fakes.answers.prisma = async (model, method) => {
		if (model === "file" && method === "update") throw new Error("P2025")
		return null
	}
	fakes.answers.createTrack = async () => true
	fileWatcher.scheduleUnlinkFile({ ino: 202n, path: "e.flac" })
	await fileWatcher.onAdd("/nonexistent-test-library/e-moved.flac", stats(202))
	await fileWatcher.onAdd("/nonexistent-test-library/f.flac", stats(203))
	const draining = fileWatcher.enqueueResolve("202")
	fileWatcher.enqueueResolve("203")
	await draining
	now = await read()
	assert.equal(now.processed - before.processed, 3)
	assert.equal(now.failures - before.failures, 2)
	assert.equal(now.count - before.count, 3)
})

test("an error handled downstream is a processed attempt, not a failure", async () => {
	const before = await read()
	// createTrack logs and returns false for an unreadable or non-music file
	fakes.answers.createTrack = async () => false
	await fileWatcher.onAdd("/nonexistent-test-library/notes.txt", stats(301))
	await fileWatcher.enqueueResolve("301")
	// removing a file row that has no track only logs
	fileWatcher.scheduleUnlinkFile({ ino: 302n, path: "g.flac" })
	await fileWatcher.enqueueResolve("302")
	const now = await read()
	assert.equal(now.processed - before.processed, 2)
	assert.equal(now.failures - before.failures, 0)
})

test("scrapes only read: no work, no database, no watcher call, no queue change", async () => {
	await fileWatcher.onAdd("/nonexistent-test-library/h.flac", stats(401))
	const calls = fakes.calls.length
	const pending = [...fileWatcher.pending.keys()]
	const backlog = fileWatcher.resolveQueue.length
	const first = await scrape()
	for (let i = 0; i < 5; i++) assert.deepEqual(await scrape(), first)
	assert.equal(fakes.calls.length, calls)
	assert.deepEqual([...fileWatcher.pending.keys()], pending)
	assert.equal(fileWatcher.resolveQueue.length, backlog)
	clearTimeout(fileWatcher.pending.get("401").timeout)
	fileWatcher.pending.delete("401")
})
