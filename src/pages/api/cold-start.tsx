import { NextApiRequest, NextApiResponse } from "next"
import { prisma } from "server/db/client"
import { fileWatcher } from "server/persistent/watcher"
import createTrack, { tryAgainLater } from "server/db/createTrack"
import listFilesFromDir from "server/db/listFilesFromDir"
import log from "utils/logger"
import { socketServer } from "utils/typedWs/server"
import { stat } from "fs/promises"
import { join } from "path"
import { env } from "env/server.mjs"

// @ts-expect-error -- declaring a global for persisting the instance, but not a global type because it must be imported
export const loadingStatus = (globalThis.loadingStatus || {
	populated: false,
	promise: null,
}) as {
	populated: boolean
	promise: Promise<null | void> | null
}
// @ts-expect-error -- see above
globalThis.loadingStatus = loadingStatus

// A file may arrive after the initial directory walk. An I/O error is not
// evidence of a deletion.
async function stillMissing(path: string) {
	try {
		await stat(path)
		return false
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return true
		throw error
	}
}

function act() {
	if (loadingStatus.promise) {
		return
	}
	let total = 0
	let done = 0
	const interval = setInterval(() => {
		const progress = total
			? done / total
			: 0
		socketServer.emit("loading", progress)
	}, 500)
	loadingStatus.promise = Promise.all([
		listFilesFromDir(),
		listFilesFromDir(".meta").catch((error: NodeJS.ErrnoException) => {
			// A new library has no cover directory until its first import.
			if (error.code === "ENOENT" && error.path === join(env.NEXT_PUBLIC_MUSIC_LIBRARY_FOLDER, ".meta")) return []
			throw error
		}),
		prisma.image.findMany({ select: { path: true } }),
	])
		.then(async ([trackFiles, imageFiles, images]) => {
			const imagePaths = new Set(imageFiles)
			const root = env.NEXT_PUBLIC_MUSIC_LIBRARY_FOLDER
			if ((images.length || imagePaths.size) && !images.some(image => imagePaths.has(join(root, image.path)))) {
				throw new Error("Cover directory and database do not match")
			}
			if (!trackFiles.length && await prisma.file.findFirst({ select: { id: true } })) {
				throw new Error("Empty library with existing tracks")
			}

			// Indexing can create covers after the directory walk. Never use
			// that snapshot to delete files or image records. The watcher
			// still schedules its normal cleanup on file changes.
			const BATCH_SIZE = 10
			total = trackFiles.length
			for (let i = 0; i < trackFiles.length; i += BATCH_SIZE) {
				const batch = trackFiles.slice(i, i + BATCH_SIZE)
				const results = await Promise.allSettled(batch.map(file => createTrack(file)))
				for (const result of results) {
					if (result.status === "rejected") throw result.reason
				}
				done += batch.length
			}
			return new Set(trackFiles)
		})
		.then(async (trackPaths) => {
			if (trackPaths.size) {
				// remove tracks without files
				const orphanTracks = await prisma.track.findMany({
					where: { file: { is: null } },
					select: { id: true, name: true }
				})
				for (const track of orphanTracks) {
					const deletedTrack = await fileWatcher.removeTrackFromDb(track.id)
					if (deletedTrack) {
						log("event", "event", "fswatcher", `track ${track.name} removed because no associated file was found`)
					} else {
						log("error", "error", "fswatcher", `couldn't delete a file that was just obtained through a prisma query... id#${track.id}`)
					}
				}

				// Recheck missing tracks before removing their database records.
				tracks: {
					const chunkSize = 300
					let cursor = 0
					let dbFiles
					do {
						dbFiles = await prisma.file.findMany({
							take: chunkSize,
							skip: cursor,
							select: { path: true },
						})
						cursor += chunkSize
						for (const dbFile of dbFiles) {
							const absolutePath = join(env.NEXT_PUBLIC_MUSIC_LIBRARY_FOLDER, dbFile.path)
							if (!trackPaths.has(absolutePath) && await stillMissing(absolutePath)) {
								await fileWatcher.removeFileFromDb(absolutePath)
							}
						}
					} while (dbFiles.length === chunkSize)
				}
			}

			// remove old acoustidStorage lookups
			await prisma.acoustidStorage.deleteMany({
				where: {
					updatedAt: {
						lte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) // older than a week
					}
				}
			})
			await tryAgainLater()
			loadingStatus.populated = true
			socketServer.onConnection("loading", 1)
			log("ready", "ready", "fswatcher", "Library scan complete")
		})
		.catch(() => {
			log("error", "error", "fswatcher", "Library scan failed. A later request can retry.")
		})
		.finally(() => {
			socketServer.emit("loading", 1)
			clearInterval(interval)
			loadingStatus.promise = null
		})
}

export default async function coldStart(req: NextApiRequest, res: NextApiResponse) {
	res.setHeader("Cache-Control", "no-store")
	if (req.query.status === "1") {
		return res.status(loadingStatus.promise ? 202 : 204).end()
	}
	if (loadingStatus.populated) {
		return res.status(204).end()
	}
	act()
	return res.status(202).end()
}
