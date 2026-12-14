import { CONTENT_TYPE, renderMetrics } from "server/persistent/metrics"

// Node, to share the process's globals with the watcher. Dynamic, so every
// request reads the current values instead of a copy made at build time.
export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** Prometheus text for the file watcher. See "Watcher metrics" in the README. */
export function GET(request: Request) {
	// Next also sends `/_next/data/<build>/internal/metrics.json` here, outside `/internal/`
	if (new URL(request.url).pathname !== "/internal/metrics") return new Response(null, { status: 404 })
	const body = renderMetrics()
	// the watcher is not loaded in this process yet: nothing to report
	if (body === null) return new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } })
	return new Response(body, { headers: { "Content-Type": CONTENT_TYPE, "Cache-Control": "no-store" } })
}
