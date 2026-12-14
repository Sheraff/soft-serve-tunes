import { createServer, type Server } from "node:http"
import log from "utils/logger"

/*
 * Prometheus text (format 0.0.4) for the file watcher, on a private listener
 * that is off unless METRICS_PORT is set. See "Watcher metrics" in the README
 * for what each value means.
 *
 * A scrape only reads the numbers kept here and the size of the watcher's two
 * queues: it never touches the disk or the database, and never starts work.
 */

export const WATCHER_STATES = ["starting", "ready", "error"] as const
export type WatcherState = typeof WATCHER_STATES[number]

/**
 * How an attempt at a queued change ended, each attempt in exactly one:
 * - success: the change was confirmed, such as a saved move, a removal that
 *   deleted the file and its track, or an addition `createTrack` confirmed
 * - failure: the attempt threw
 * - unconfirmed: it ended without throwing and without confirming the change,
 *   such as `createTrack` returning false for a duplicate it skipped on purpose
 *   or for a file it could not save
 */
export const WATCHER_RESULTS = ["success", "failure", "unconfirmed"] as const
export type WatcherResult = typeof WATCHER_RESULTS[number]

/** Upper bounds, in seconds, of the processing duration histogram. */
const DURATION_BUCKETS = [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300] as const

/** Unix time, in seconds, at which this Node process started. */
const PROCESS_START_SECONDS = Math.round(performance.timeOrigin) / 1000

const CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8"

type Recorded = {
	state: WatcherState
	/** Finished attempts by result. Their sum is the histogram's count. */
	results: Record<WatcherResult, number>
	/** Cumulative: attempts that took at most DURATION_BUCKETS[i] seconds. */
	buckets: number[]
	seconds: number
}

// Kept on globalThis, like the watcher, so that a module reload in development
// does not restart the counters within the same process.
// @ts-expect-error -- declaring a global for persisting the instance, but not a global type because it must be imported
const recorded = (globalThis.watcherMetrics ||= {
	state: "starting",
	results: { success: 0, failure: 0, unconfirmed: 0 },
	buckets: DURATION_BUCKETS.map(() => 0),
	seconds: 0,
}) as Recorded

export function setWatcherState(state: WatcherState) {
	recorded.state = state
}

/**
 * Records one finished attempt at a queued change, once, with its result.
 * Anything other than a known result counts as unconfirmed, never as a
 * success or a failure.
 */
export function recordAttempt(seconds: number, result: WatcherResult) {
	const duration = Number.isFinite(seconds) && seconds > 0 ? seconds : 0
	recorded.results[WATCHER_RESULTS.includes(result) ? result : "unconfirmed"]++
	recorded.seconds += duration
	DURATION_BUCKETS.forEach((bound, i) => {
		if (duration <= bound) recorded.buckets[i]!++
	})
}

export type QueueSizes = {
	/** Changes still waiting out the debounce delay. */
	pending: number
	/** Changes past the delay that are not finished, the one in progress included. */
	backlog: number
}

export function renderMetrics({ pending, backlog }: QueueSizes): string {
	const attempts = WATCHER_RESULTS.reduce((sum, result) => sum + recorded.results[result], 0)
	return [
		"# HELP watcher_pending_changes Changed files still waiting out the debounce delay.",
		"# TYPE watcher_pending_changes gauge",
		`watcher_pending_changes ${pending}`,
		"# HELP watcher_backlog Changes past the debounce delay and not finished, including the one being processed.",
		"# TYPE watcher_backlog gauge",
		`watcher_backlog ${backlog}`,
		"# HELP watcher_state Lifecycle state of the file watcher, 1 for the current state.",
		"# TYPE watcher_state gauge",
		...WATCHER_STATES.map((state) => `watcher_state{state="${state}"} ${state === recorded.state ? 1 : 0}`),
		"# HELP watcher_processed_total Finished attempts at queued changes by result: success (confirmed), failure (threw) or unconfirmed.",
		"# TYPE watcher_processed_total counter",
		...WATCHER_RESULTS.map((result) => `watcher_processed_total{result="${result}"} ${recorded.results[result]}`),
		"# HELP watcher_processing_duration_seconds Duration of each attempt at a queued change.",
		"# TYPE watcher_processing_duration_seconds histogram",
		...DURATION_BUCKETS.map((bound, i) => `watcher_processing_duration_seconds_bucket{le="${bound}"} ${recorded.buckets[i]}`),
		`watcher_processing_duration_seconds_bucket{le="+Inf"} ${attempts}`,
		`watcher_processing_duration_seconds_sum ${recorded.seconds}`,
		`watcher_processing_duration_seconds_count ${attempts}`,
		"# HELP process_start_time_seconds Start time of the process since unix epoch in seconds.",
		"# TYPE process_start_time_seconds gauge",
		`process_start_time_seconds ${PROCESS_START_SECONDS}`,
		"",
	].join("\n")
}

export type MetricsConfig = { port: number, host: "127.0.0.1" | "0.0.0.0" }

/**
 * "off" when METRICS_PORT is unset or empty. Otherwise the reason it cannot be
 * used, unless the port is a whole number from 1 to 65535 that is not one of
 * `taken`, and the host is unset, 127.0.0.1 or 0.0.0.0.
 */
export function readMetricsConfig(port: string | undefined, host: string | undefined, taken: number[]): MetricsConfig | "off" | { invalid: string } {
	if (port === undefined || port === "") return "off"
	if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) return { invalid: "METRICS_PORT must be a whole number from 1 to 65535" }
	if (taken.includes(Number(port))) return { invalid: "METRICS_PORT is the port of the app or of its WebSocket server" }
	if (host === undefined || host === "" || host === "127.0.0.1") return { port: Number(port), host: "127.0.0.1" }
	if (host === "0.0.0.0") return { port: Number(port), host }
	return { invalid: "METRICS_HOST must be unset, 127.0.0.1 or 0.0.0.0" }
}

/**
 * Starts the listener once per process; later calls, such as a module reload
 * in development, return the first result. It never keeps the process alive.
 * An invalid setting, a port in `taken` or a failure to listen, such as a port
 * another process holds, only turns the endpoint off and logs one line.
 */
export function startMetricsServer(port: string | undefined, host: string | undefined, taken: number[], read: () => QueueSizes): Server | null {
	// @ts-expect-error -- see above
	if (globalThis.watcherMetricsServer !== undefined) return globalThis.watcherMetricsServer
	const config = readMetricsConfig(port, host, taken)
	if (config === "off" || "invalid" in config) {
		if (config !== "off") log("error", "error", "fswatcher", `metrics endpoint off: ${config.invalid}`)
		// @ts-expect-error -- see above
		globalThis.watcherMetricsServer = null
		return null
	}

	const server = createServer((req, res) => {
		if (req.url !== "/metrics") {
			res.writeHead(404, { "Content-Length": 0 }).end()
			return
		}
		if (req.method !== "GET" && req.method !== "HEAD") {
			res.writeHead(405, { "Allow": "GET, HEAD", "Content-Length": 0 }).end()
			return
		}
		let body: string
		try {
			body = renderMetrics(read())
		} catch {
			res.writeHead(500, { "Content-Length": 0 }).end()
			return
		}
		res.writeHead(200, {
			"Content-Type": CONTENT_TYPE,
			"Content-Length": Buffer.byteLength(body),
			"Cache-Control": "no-store",
		})
		res.end(body)
	})
	server.requestTimeout = 5_000
	server.headersTimeout = 5_000
	server.keepAliveTimeout = 1_000
	server.maxConnections = 8
	server.on("error", (error: NodeJS.ErrnoException) => {
		log("error", "error", "fswatcher", `metrics endpoint unavailable (${error.code ?? "error"}), the app continues without it`)
	})
	server.listen(config.port, config.host, () => {
		log("ready", "ready", "fswatcher", `metrics on http://${config.host}:${config.port}/metrics`)
	})
	server.unref()
	// @ts-expect-error -- see above
	globalThis.watcherMetricsServer = server
	return server
}

/** Closes the listener, if any, so that the next start creates a new one. */
export async function stopMetricsServer() {
	// @ts-expect-error -- see above
	const server = globalThis.watcherMetricsServer as Server | null | undefined
	// @ts-expect-error -- see above
	globalThis.watcherMetricsServer = undefined
	if (!server?.listening) return
	await new Promise((resolve) => server.close(resolve))
}
