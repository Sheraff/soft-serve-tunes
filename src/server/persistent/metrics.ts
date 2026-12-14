/*
 * Prometheus text (format 0.0.4) for the file watcher, served by
 * `GET /internal/metrics` (src/app/internal/metrics/route.ts). See "Watcher
 * metrics" in the README for what each value means.
 *
 * A scrape only reads the numbers kept here and the size of the watcher's two
 * queues: it never loads the watcher, touches the disk or the database, or
 * starts work.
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

export const CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8"

type Recorded = {
	state: WatcherState
	/** Finished attempts by result. Their sum is the histogram's count. */
	results: Record<WatcherResult, number>
	/** Cumulative: attempts that took at most DURATION_BUCKETS[i] seconds. */
	buckets: number[]
	seconds: number
	/** Set when the watcher loads. Until then there is nothing to serve. */
	queues?: () => QueueSizes
}

// Kept on globalThis, like the watcher, so that the route's bundle reads what
// the watcher's bundle records, and a module reload in development does not
// restart the counters within the same process.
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

/** Called by the watcher when it loads, with how to read its queues. */
export function serveQueues(read: () => QueueSizes) {
	recorded.queues = read
}

/** The text to serve, or null while the watcher is not loaded in this process. */
export function renderMetrics(): string | null {
	if (!recorded.queues) return null
	const { pending, backlog } = recorded.queues()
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
