import { type ChildProcess, fork } from "node:child_process"
import { createHash } from "node:crypto"
import { createReadStream, existsSync } from "node:fs"
import { join, resolve as resolvePath } from "node:path"
import { Prisma } from "@prisma/client"
import { env } from "env/server.mjs"
import { prisma } from "server/db/client"
import { TRACK_TRAITS, type TrackFeatureValues } from "server/db/trackTraits"
import log from "utils/logger"
import retryable from "utils/retryable"
import { socketServer } from "utils/typedWs/server"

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

/** Like fpcalc, the worker is not bundled: it is started from its source file. */
const WORKER_PATH = join(process.cwd(), "src", "server", "persistent", "audioFeatures", "worker.mjs")

const MODEL_FOLDER = resolvePath(process.cwd(), env.AUDIO_FEATURES_MODEL_FOLDER)
const MODEL_FILES = ["encoder.onnx", "head.json", "head.bin"]

const TRACK_TIMEOUT = 5 * 60_000
/** How long to wait for other tracks before stopping the worker, and telling the clients about the new values */
const IDLE_TIMEOUT = 30_000
/** For problems that don't come from the track itself */
const MAX_ATTEMPTS = 3
/** After this many problems in a row, the other tracks would not work either (no ffmpeg, damaged model, no memory...) */
const MAX_CONSECUTIVE_PROBLEMS = 3

/**
 * Spotify was asked about the closest match it had, which can be another
 * recording. Lengths that differ more than this tell that it was. The model
 * is not trained on these tracks either.
 */
const MAX_SECONDS_FROM_SPOTIFY = 15

export type WorkerRequest = { path: string }
export type WorkerResponse =
	| { features: TrackFeatureValues }
	/** there is no audio to measure in this file, trying again is useless */
	| { unreadable: string }
	/** anything else, which says nothing about the file */
	| { error: string }

/**
 * Identifies the content of the model files. It is saved with what the model
 * measured: when the files change, tracks are measured again.
 */
async function readModelVersion() {
	const hash = createHash("sha256")
	for (const file of MODEL_FILES) {
		for await (const chunk of createReadStream(join(MODEL_FOLDER, file), { highWaterMark: 1024 * 1024 })) hash.update(chunk)
	}
	return hash.digest("hex").slice(0, 16)
}

class AudioFeatures {
	#pending = new Set<string>()
	#running = false
	#worker: ChildProcess | null = null
	#idleTimeout: NodeJS.Timeout | null = null
	#backfill: Promise<void> | null = null
	#model: string | null = null
	/** whether tracks were left out because of a problem that might be gone */
	#gaveUp = false
	/** whether values changed since the clients were told */
	#hasNews = false

	constructor() {
		process.once("exit", () => this.#worker?.kill())
	}

	/** Measure a track, unless it already has up-to-date values. */
	enqueue(trackId: string) {
		this.#pending.add(trackId)
		if (this.#gaveUp) this.backfill()
		else this.#run()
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
				"trackId", source, danceability, energy, speechiness, acousticness, instrumentalness, liveness, valence
			)
			SELECT
				spotify."trackId", 'spotify', danceability, energy, speechiness, acousticness, instrumentalness, liveness, valence
			FROM public."SpotifyTrack" spotify
			INNER JOIN public."File" files ON files."trackId" = spotify."trackId"
			WHERE ABS(files.duration - spotify."durationMs" / 1000.0) <= ${Prisma.raw(String(MAX_SECONDS_FROM_SPOTIFY))}
				AND danceability > 0
				AND energy IS NOT NULL
				AND speechiness IS NOT NULL
				AND acousticness IS NOT NULL
				AND instrumentalness IS NOT NULL
				AND liveness IS NOT NULL
				AND valence IS NOT NULL
			ON CONFLICT ("trackId") DO NOTHING
		`
		if (copied) {
			log("event", "event", "features", `copied Spotify's audio features of ${copied} tracks`)
			this.#hasNews = true
			this.#notify()
		}
		const model = await this.#getModel()
		if (!model) return
		const missing = await prisma.track.findMany({
			where: {
				file: { isNot: null },
				OR: [
					{ features: { is: null } },
					{ features: { is: { source: { not: "spotify" }, OR: [{ model: null }, { model: { not: model } }] } } },
				],
			},
			orderBy: { createdAt: "desc" },
			select: { id: true },
		})
		this.#gaveUp = false
		if (missing.length) log("info", "queue", "features", `${missing.length} tracks to measure`)
		missing.forEach(({ id }) => this.#pending.add(id))
		this.#run()
	}

	async #run() {
		if (this.#running || !this.#pending.size) return
		this.#running = true
		this.#cancelIdle()
		try {
			const model = await this.#getModel()
			if (model) await this.#measurePending(model)
			else this.#pending.clear()
		} catch (e) {
			log("error", "error", "features", "could not measure tracks")
			console.error(e)
			this.#gaveUp = true
		} finally {
			this.#running = false
			this.#idleTimeout = setTimeout(() => {
				this.#stopWorker()
				this.#notify()
			}, IDLE_TIMEOUT)
			this.#idleTimeout.unref()
		}
	}

	async #measurePending(model: string) {
		const attempts = new Map<string, number>()
		let problems = 0
		let measured = 0
		// a Set iterates in insertion order, and also over what is added during the loop
		for (const trackId of this.#pending) {
			this.#pending.delete(trackId)
			try {
				const result = await this.#measure(trackId, model)
				if (result === "skipped") continue
				if (result === "measured") measured++
				this.#hasNews = true
				problems = 0
			} catch (e) {
				log("error", "error", "features", `could not measure track ${trackId}`)
				console.error(e)
				// start again with a new worker, this one might be in a bad state
				this.#stopWorker()
				const attempt = (attempts.get(trackId) ?? 0) + 1
				attempts.set(trackId, attempt)
				if (attempt < MAX_ATTEMPTS) this.#pending.add(trackId)
				else this.#gaveUp = true
				if (++problems >= MAX_CONSECUTIVE_PROBLEMS) {
					log("error", "error", "features", `giving up on ${this.#pending.size} tracks until the next start or added track, ${problems} problems in a row`)
					this.#pending.clear()
					this.#gaveUp = true
				}
			}
		}
		if (measured) log("ready", "ready", "features", `measured ${measured} tracks`)
	}

	/** Throws when something else than the file prevented the measure: nothing is saved, so that it can be tried again. */
	async #measure(trackId: string, model: string) {
		const track = await retryable(() => prisma.track.findUnique({
			where: { id: trackId },
			select: {
				file: { select: { path: true } },
				features: { select: { source: true, model: true } },
			},
		}))
		// the track might have been removed, or measured, while it was waiting
		if (!track?.file) return "skipped"
		if (track.features && (track.features.source === "spotify" || track.features.model === model)) return "skipped"

		const path = join(env.NEXT_PUBLIC_MUSIC_LIBRARY_FOLDER, track.file.path)
		// probably being moved: the next backfill will find it again
		if (!existsSync(path)) return "skipped"
		const response = await this.#ask({ path })
		if ("error" in response) throw new Error(`${track.file.path}: ${response.error}`)
		const isMeasured = "features" in response
		if (!isMeasured) {
			log("warn", "warn", "features", `could not read ${track.file.path}: ${response.unreadable}`)
		}
		const values = isMeasured
			? response.features
			: Object.fromEntries(TRACK_TRAITS.map(trait => [trait, null]))
		const data = {
			...values,
			source: isMeasured ? "audio" : "failed",
			model,
			computedAt: new Date(),
		}
		await retryable(async () => {
			// not an upsert: it would throw if the track was removed in the meantime
			const { count } = await prisma.trackFeatures.updateMany({ where: { trackId, source: { not: "spotify" } }, data })
			if (count || !(await prisma.track.count({ where: { id: trackId } }))) return
			// skipped if Spotify's values were copied in the meantime
			await prisma.trackFeatures.createMany({ data: { ...data, trackId }, skipDuplicates: true })
		})
		return isMeasured ? "measured" : "unreadable"
	}

	/** Version of the model, or null when it is not installed. Read once: restart the app after changing the files. */
	async #getModel() {
		const missingFile = MODEL_FILES.find(file => !existsSync(join(MODEL_FOLDER, file)))
		if (missingFile) {
			log("warn", "warn", "features", `${missingFile} is missing from ${MODEL_FOLDER}, tracks will not be measured`)
			return null
		}
		return this.#model ||= await readModelVersion()
	}

	/** Suggestions are cached by the clients, and depend on the values of all tracks. */
	#notify() {
		if (!this.#hasNews) return
		this.#hasNews = false
		socketServer.emit("metrics", { type: "features" })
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
				reject(new Error(`audio features worker stopped (${signal ?? code}) while measuring ${request.path}`))
			}
			const onError = (cause: Error) => {
				stop()
				reject(new Error("audio features worker failed", { cause }))
			}
			const timeout = setTimeout(() => {
				stop()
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
