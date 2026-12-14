import { test, afterEach } from "node:test"
import assert from "node:assert/strict"
import { createServer, request } from "node:http"
import { once } from "node:events"
import "./hooks.mjs"
import { parseExposition, valueOf } from "./exposition.mjs"

const metrics = await import("server/persistent/metrics")
const { readMetricsConfig, recordAttempt, renderMetrics, setWatcherState, startMetricsServer, stopMetricsServer, WATCHER_RESULTS, WATCHER_STATES } = metrics

const QUEUES = () => ({ pending: 2, backlog: 1 })
const TAKEN = [3000, 3001]

afterEach(() => stopMetricsServer())

/** A port nothing listens on right now. */
async function freePort() {
	const probe = createServer().listen(0, "127.0.0.1")
	await once(probe, "listening")
	const { port } = probe.address()
	await new Promise((resolve) => probe.close(resolve))
	return port
}

function get(port, path = "/metrics", method = "GET", headers = {}) {
	return new Promise((resolve, reject) => {
		const req = request({ host: "127.0.0.1", port, path, method, headers, agent: false }, (res) => {
			const chunks = []
			res.on("data", (chunk) => chunks.push(chunk))
			res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }))
		})
		req.on("error", reject)
		req.end()
	})
}

function captureLogs(t) {
	const lines = []
	t.mock.method(console, "log", (...args) => lines.push(args.join(" ")))
	return lines
}

test("the exposition follows the wire rules, with every family and no other label than state, result and le", () => {
	const samples = parseExposition(renderMetrics({ pending: 0, backlog: 0 }))
	assert.deepEqual([...new Set(samples.map((s) => s.family))], [
		"watcher_pending_changes",
		"watcher_backlog",
		"watcher_state",
		"watcher_processed_total",
		"watcher_processing_duration_seconds",
		"process_start_time_seconds",
	])
	for (const sample of samples) {
		for (const label of Object.keys(sample.labels)) assert.ok(["state", "result", "le"].includes(label))
	}
	assert.equal(valueOf(samples, "watcher_pending_changes"), 0)
	assert.equal(valueOf(samples, "watcher_backlog"), 0)
	// before any attempt, as on a cold start: each result is served, at 0
	assert.deepEqual(WATCHER_RESULTS, ["success", "failure", "unconfirmed"])
	assert.deepEqual(
		samples.filter((s) => s.family === "watcher_processed_total").map((s) => [s.labels.result, s.value]),
		[["success", 0], ["failure", 0], ["unconfirmed", 0]],
	)
	assert.equal(valueOf(samples, "watcher_processing_duration_seconds_count"), 0)
})

test("the process start time is a fixed Unix time in seconds", () => {
	const first = valueOf(parseExposition(renderMetrics(QUEUES())), "process_start_time_seconds")
	const second = valueOf(parseExposition(renderMetrics(QUEUES())), "process_start_time_seconds")
	assert.equal(first, second)
	assert.ok(Math.abs(first - (Date.now() / 1000 - process.uptime())) < 5)
})

test("each attempt counts once in the counters and the histogram", () => {
	const before = parseExposition(renderMetrics(QUEUES()))
	const read = (samples, name, labels) => valueOf(samples, name, labels)
	recordAttempt(0.05, "success")
	recordAttempt(0.3, "failure")
	recordAttempt(7, "unconfirmed")
	recordAttempt(1_000, "failure")
	recordAttempt(-1, "success") // a clock step back counts as zero seconds
	recordAttempt(Number.NaN, "unconfirmed")
	const after = parseExposition(renderMetrics(QUEUES()))
	const delta = (name, labels) => read(after, name, labels) - read(before, name, labels)
	assert.equal(delta("watcher_processed_total", { result: "success" }), 2)
	assert.equal(delta("watcher_processed_total", { result: "failure" }), 2)
	assert.equal(delta("watcher_processed_total", { result: "unconfirmed" }), 2)
	assert.equal(delta("watcher_processing_duration_seconds_count"), 6)
	assert.equal(delta("watcher_processing_duration_seconds_bucket", { le: "0.1" }), 3)
	assert.equal(delta("watcher_processing_duration_seconds_bucket", { le: "0.25" }), 3)
	assert.equal(delta("watcher_processing_duration_seconds_bucket", { le: "0.5" }), 4)
	assert.equal(delta("watcher_processing_duration_seconds_bucket", { le: "5" }), 4)
	assert.equal(delta("watcher_processing_duration_seconds_bucket", { le: "10" }), 5)
	assert.equal(delta("watcher_processing_duration_seconds_bucket", { le: "300" }), 5)
	assert.equal(delta("watcher_processing_duration_seconds_bucket", { le: "+Inf" }), 6)
	assert.ok(Math.abs(delta("watcher_processing_duration_seconds_sum") - 1_007.35) < 1e-9)
})

test("a result other than the three counts as unconfirmed, never as a success or a failure", () => {
	const before = parseExposition(renderMetrics(QUEUES()))
	for (const result of [undefined, null, false, true, "", "processed", "Success", "__proto__", "toString"]) recordAttempt(0.01, result)
	const after = parseExposition(renderMetrics(QUEUES()))
	const delta = (name, labels) => valueOf(after, name, labels) - valueOf(before, name, labels)
	assert.equal(delta("watcher_processed_total", { result: "success" }), 0)
	assert.equal(delta("watcher_processed_total", { result: "failure" }), 0)
	assert.equal(delta("watcher_processed_total", { result: "unconfirmed" }), 9)
	assert.equal(delta("watcher_processing_duration_seconds_count"), 9)
	assert.equal(after.filter((s) => s.family === "watcher_processed_total").length, 3, "no other series")
})

test("exactly one state is 1", () => {
	for (const state of WATCHER_STATES) {
		setWatcherState(state)
		const samples = parseExposition(renderMetrics(QUEUES())).filter((s) => s.name === "watcher_state")
		assert.deepEqual(samples.map((s) => [s.labels.state, s.value]), WATCHER_STATES.map((s) => [s, s === state ? 1 : 0]))
	}
})

test("METRICS_PORT and METRICS_HOST are read strictly", () => {
	const taken = [3000, 3001]
	assert.equal(readMetricsConfig(undefined, undefined, taken), "off")
	assert.equal(readMetricsConfig("", "0.0.0.0", taken), "off")
	assert.deepEqual(readMetricsConfig("9464", undefined, taken), { port: 9464, host: "127.0.0.1" })
	assert.deepEqual(readMetricsConfig("1", "", taken), { port: 1, host: "127.0.0.1" })
	assert.deepEqual(readMetricsConfig("65535", "127.0.0.1", taken), { port: 65535, host: "127.0.0.1" })
	assert.deepEqual(readMetricsConfig("9464", "0.0.0.0", taken), { port: 9464, host: "0.0.0.0" })
	for (const port of ["0", "65536", "99999", "-1", "+80", "080", " 80", "80 ", "8.0", "1e3", "0x50", "port"]) {
		assert.match(readMetricsConfig(port, undefined, taken).invalid, /^METRICS_PORT must be/, port)
	}
	for (const port of ["3000", "3001"]) {
		assert.match(readMetricsConfig(port, "127.0.0.1", taken).invalid, /^METRICS_PORT is the port of the app/, port)
	}
	for (const host of ["localhost", "::", "::1", "198.51.100.2", "0.0.0.0 ", "example.com"]) {
		assert.match(readMetricsConfig("9464", host, taken).invalid, /^METRICS_HOST must be/, host)
	}
})

test("no listener and no log line unless METRICS_PORT is set", (t) => {
	const logs = captureLogs(t)
	assert.equal(startMetricsServer(undefined, undefined, TAKEN, QUEUES), null)
	assert.deepEqual(logs, [])
})

test("an invalid setting logs one line, without the value, and starts nothing", async (t) => {
	for (const [port, host] of [["70000", undefined], ["9464", "203.0.113.7"], ["3001", undefined]]) {
		const logs = captureLogs(t)
		assert.equal(startMetricsServer(port, host, TAKEN, QUEUES), null)
		assert.equal(startMetricsServer("9464", undefined, TAKEN, QUEUES), null, "the first result stays")
		assert.equal(logs.length, 1)
		assert.match(logs[0], /metrics endpoint off: METRICS_/)
		assert.ok(!logs[0].includes(port) && !logs[0].includes(String(host)))
		await stopMetricsServer()
		t.mock.restoreAll()
	}
})

test("serves GET /metrics on loopback only, once per process", async (t) => {
	const logs = captureLogs(t)
	const port = await freePort()
	const server = startMetricsServer(String(port), undefined, TAKEN, QUEUES)
	await once(server, "listening")
	assert.deepEqual(server.address(), { address: "127.0.0.1", family: "IPv4", port })
	assert.equal(startMetricsServer(String(port), undefined, TAKEN, QUEUES), server, "a second start reuses the listener")

	// a reloaded copy of the module, as in development, shares the listener and the counters
	const reloaded = await import(new URL("../../src/server/persistent/metrics.ts?reload", import.meta.url).href)
	assert.notEqual(reloaded.renderMetrics, renderMetrics)
	assert.equal(reloaded.startMetricsServer(String(port), undefined, TAKEN, QUEUES), server)
	recordAttempt(0.01, "success")
	assert.equal(reloaded.renderMetrics(QUEUES()), renderMetrics(QUEUES()))

	const res = await get(port, "/metrics", "GET", { "Accept-Encoding": "gzip, deflate, br" })
	assert.equal(res.status, 200)
	assert.equal(res.headers["content-type"], "text/plain; version=0.0.4; charset=utf-8")
	assert.equal(res.headers["content-encoding"], undefined)
	assert.equal(Number(res.headers["content-length"]), Buffer.byteLength(res.body))
	assert.equal(res.body, renderMetrics(QUEUES()))
	const samples = parseExposition(res.body)
	assert.equal(valueOf(samples, "watcher_pending_changes"), 2)
	assert.equal(valueOf(samples, "watcher_backlog"), 1)

	const head = await get(port, "/metrics", "HEAD")
	assert.equal(head.status, 200)
	assert.equal(head.body, "")
	assert.equal((await get(port, "/")).status, 404)
	assert.equal((await get(port, "/metrics/")).status, 404)
	assert.equal((await get(port, "/metrics?debug")).status, 404)
	assert.equal((await get(port, "/api/cold-start")).status, 404)
	const post = await get(port, "/metrics", "POST")
	assert.equal(post.status, 405)
	assert.equal(post.headers.allow, "GET, HEAD")

	assert.equal(logs.length, 1, "one line when listening, none per scrape")
	assert.equal(logs[0].includes(`127.0.0.1:${port}/metrics`), true)
	assert.ok(!logs.some((line) => /watcher_|process_start/.test(line)), "no measurement in the log")
})

test("a port already in use logs one line and leaves the process running", async (t) => {
	const logs = captureLogs(t)
	const taken = createServer().listen(0, "127.0.0.1")
	await once(taken, "listening")
	const { port } = taken.address()
	try {
		const server = startMetricsServer(String(port), "127.0.0.1", TAKEN, QUEUES)
		await once(server, "error")
		await new Promise((resolve) => setImmediate(resolve))
		assert.equal(server.listening, false)
		assert.equal(logs.length, 1)
		assert.match(logs[0], /metrics endpoint unavailable \(EADDRINUSE\), the app continues without it/)
		assert.equal(startMetricsServer(String(port), "127.0.0.1", TAKEN, QUEUES), server, "no retry within the process")
	} finally {
		await new Promise((resolve) => taken.close(resolve))
	}
})

test("a failing read answers 500 without crashing", async (t) => {
	captureLogs(t)
	const port = await freePort()
	const server = startMetricsServer(String(port), undefined, TAKEN, () => {
		throw new Error("boom")
	})
	await once(server, "listening")
	const res = await get(port)
	assert.equal(res.status, 500)
	assert.equal(res.body, "")
})

test("stopping closes the listener", async (t) => {
	captureLogs(t)
	const port = await freePort()
	const server = startMetricsServer(String(port), undefined, TAKEN, QUEUES)
	await once(server, "listening")
	await stopMetricsServer()
	assert.equal(server.listening, false)
	await assert.rejects(get(port), { code: "ECONNREFUSED" })
})
