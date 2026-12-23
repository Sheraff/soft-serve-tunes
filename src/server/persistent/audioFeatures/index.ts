import { type ChildProcess, fork } from "node:child_process"
import { existsSync } from "node:fs"
import { join, resolve as resolvePath } from "node:path"
import { env } from "env/server.mjs"
import { prisma } from "server/db/client"
import { TRACK_TRAITS, type TrackFeatureValues } from "server/db/trackTraits"
import log from "utils/logger"
import retryable from "utils/retryable"

/*
 * Measures how tracks sound (danceability, energy...) from their files, and
 * keeps the result in the TrackFeatures table. See "Audio features" in the
 * README.
 *
 * The work happens in another process (./worker.mjs), one track at a time and
 * at low priority. That process only exists while there are tracks to measure:
 * the model uses a lot of memory, and computing in this process would block
 * the requests of the app.
 */

/**
 * Version of the model. Increase it when the files in the model folder change:
 * tracks measured (or failed) with an older version are then measured again.
 */
export const MODEL_VERSION = 1

/** Like fpcalc, the worker is not bundled: it is started from its source file. */
const WORKER_PATH = join(process.cwd(), "src", "server", "persistent", "audioFeatures", "worker.mjs")

const MODEL_FOLDER = resolvePath(process.cwd(), env.AUDIO_FEATURES_MODEL_FOLDER)
const MODEL_FILES = ["encoder.onnx", "edges.onnx", "head.json", "head.bin"]

const TRACK_TIMEOUT = 5 * 60_000
const IDLE_TIMEOUT = 30_000
/** Give up until the next start or added track when the worker itself is broken (e.g. model files are missing) */
const MAX_CONSECUTIVE_CRASHES = 3

export type WorkerRequest = { path: string }
export type WorkerResponse = { features: TrackFeatureValues } | { error: string }

class WorkerCrash extends Error { }

class AudioFeatures {
	#pending = new Set<string>()
	#running = false
	#worker: ChildProcess | null = null
	#idleTimeout: NodeJS.Timeout | null = null
	#backfill: Promise<void> | null = null

	constructor() {
		process.once("exit", () => this.#worker?.kill())
	}

	/** Measure a track, unless it already has up-to-date values. */
	enqueue(trackId: string) {
		this.#pending.add(trackId)
		this.#run()
	}

	/** Find every track without up-to-date values, and measure those that Spotify's old values don't cover. */
	backfill() {
		this.#backfill ||= this.#findMissing()
			.catch((e) => {
				log("error", "error", "features", "could not list the tracks without audio features")
				console.error(e)
			})
			.finally(() => {
				this.#backfill = null
			})
		return this.#backfill
	}

	async #findMissing() {
		// Spotify answered with 0 everywhere for tracks it could not analyse
		const copied = await prisma.$executeRaw`
			INSERT INTO public."TrackFeatures" (
				"trackId", source, version, danceability, energy, speechiness, acousticness, instrumentalness, liveness, valence
			)
			SELECT
				"trackId", 'spotify', 0, danceability, energy, speechiness, acousticness, instrumentalness, liveness, valence
			FROM public."SpotifyTrack"
			WHERE danceability > 0
				AND energy IS NOT NULL
				AND speechiness IS NOT NULL
				AND acousticness IS NOT NULL
				AND instrumentalness IS NOT NULL
				AND liveness IS NOT NULL
				AND valence IS NOT NULL
			ON CONFLICT ("trackId") DO NOTHING
		`
		if (copied) log("event", "event", "features", `copied Spotify's audio features of ${copied} tracks`)
		const missing = await prisma.track.findMany({
			where: {
				file: { isNot: null },
				OR: [
					{ features: { is: null } },
					{ features: { is: { source: { not: "spotify" }, version: { lt: MODEL_VERSION } } } },
				],
			},
			orderBy: { createdAt: "desc" },
			select: { id: true },
		})
		if (missing.length) log("info", "queue", "features", `${missing.length} tracks to measure`)
		missing.forEach(({ id }) => this.#pending.add(id))
		this.#run()
	}

	async #run() {
		if (this.#running || !this.#pending.size) return
		const missingFile = MODEL_FILES.find(file => !existsSync(join(MODEL_FOLDER, file)))
		if (missingFile) {
			log("warn", "warn", "features", `${missingFile} is missing from ${MODEL_FOLDER}, ${this.#pending.size} tracks will not be measured`)
			this.#pending.clear()
			return
		}
		this.#running = true
		this.#cancelIdle()
		let crashes = 0
		let measured = 0
		// a Set iterates in insertion order, and also over what is added during the loop
		for (const trackId of this.#pending) {
			this.#pending.delete(trackId)
			try {
				if (await this.#measure(trackId)) measured++
				crashes = 0
			} catch (e) {
				log("error", "error", "features", `could not measure track ${trackId}`)
				console.error(e)
				if (e instanceof WorkerCrash && ++crashes >= MAX_CONSECUTIVE_CRASHES) {
					log("error", "error", "features", `giving up on ${this.#pending.size} other tracks, the worker keeps crashing`)
					this.#pending.clear()
				}
			}
		}
		this.#running = false
		if (measured) log("ready", "ready", "features", `measured ${measured} tracks`)
		this.#idleTimeout = setTimeout(() => this.#stopWorker(), IDLE_TIMEOUT)
		this.#idleTimeout.unref()
	}

	async #measure(trackId: string) {
		const track = await retryable(() => prisma.track.findUnique({
			where: { id: trackId },
			select: {
				name: true,
				file: { select: { path: true } },
				features: { select: { source: true, version: true } },
			},
		}))
		// the track might have been removed, or measured, while it was waiting
		if (!track?.file) return false
		if (track.features && (track.features.source === "spotify" || track.features.version >= MODEL_VERSION)) return false

		const path = join(env.NEXT_PUBLIC_MUSIC_LIBRARY_FOLDER, track.file.path)
		// probably being moved: don't save it as a failure, the next backfill will find it again
		if (!existsSync(path)) return false
		const response = await this.#ask({ path })
		if ("error" in response) {
			log("warn", "warn", "features", `could not measure ${track.file.path}: ${response.error}`)
		}
		const values = "features" in response
			? response.features
			: Object.fromEntries(TRACK_TRAITS.map(trait => [trait, null]))
		const data = {
			...values,
			source: "features" in response ? "audio" : "failed",
			version: MODEL_VERSION,
			computedAt: new Date(),
		}
		await retryable(async () => {
			// not an upsert: it would throw if the track was removed in the meantime
			const { count } = await prisma.trackFeatures.updateMany({ where: { trackId }, data })
			if (count || !(await prisma.track.count({ where: { id: trackId } }))) return
			await prisma.trackFeatures.create({ data: { ...data, trackId } })
		})
		return "features" in response
	}

	#ask(request: WorkerRequest) {
		const worker = this.#getWorker()
		return new Promise<WorkerResponse>((resolve, reject) => {
			const stop = () => {
				clearTimeout(timeout)
				worker.off("message", onMessage)
				worker.off("exit", onExit)
				worker.off("error", onError)
			}
			const onMessage = (message: unknown) => {
				stop()
				resolve(message as WorkerResponse)
			}
			const onExit = (code: number | null, signal: string | null) => {
				stop()
				reject(new WorkerCrash(`audio features worker stopped (${signal ?? code}) while measuring ${request.path}`))
			}
			const onError = (cause: Error) => {
				stop()
				this.#stopWorker()
				reject(new WorkerCrash("audio features worker failed", { cause }))
			}
			const timeout = setTimeout(() => {
				stop()
				this.#stopWorker()
				resolve({ error: `took more than ${TRACK_TIMEOUT / 1000}s` })
			}, TRACK_TIMEOUT)
			worker.on("message", onMessage)
			worker.on("exit", onExit)
			worker.on("error", onError)
			worker.send(request)
		})
	}

	#getWorker() {
		if (this.#worker) return this.#worker
		const worker = fork(WORKER_PATH, [MODEL_FOLDER], { stdio: ["ignore", "inherit", "inherit", "ipc"] })
		worker.once("exit", () => {
			if (this.#worker === worker) this.#worker = null
		})
		this.#worker = worker
		return worker
	}

	#stopWorker() {
		this.#cancelIdle()
		this.#worker?.kill("SIGKILL")
		this.#worker = null
	}

	#cancelIdle() {
		if (this.#idleTimeout) clearTimeout(this.#idleTimeout)
		this.#idleTimeout = null
	}
}

// @ts-expect-error -- declaring a global for persisting the instance, but not a global type because it must be imported
export const audioFeatures = (globalThis.audioFeatures || new AudioFeatures()) as InstanceType<typeof AudioFeatures>
// @ts-expect-error -- see above
globalThis.audioFeatures = audioFeatures
