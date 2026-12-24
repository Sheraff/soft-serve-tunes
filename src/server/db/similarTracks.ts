import { prisma } from "server/db/client"
import { MIN_DURATION_SECONDS } from "server/db/trackTraits"

/*
 * Finds tracks that sound like others. The model that measures tracks (see
 * "Audio features" in the README) also gives each a vector, and tracks that
 * sound alike have vectors with similar directions. This says a lot more than
 * the 7 traits: the instruments, the voice, the genre...
 */

/** Playlists are often a mix: what matters is to be close to some of the seeds, not to their average */
const CLOSEST_SEEDS = 3
/** Every candidate is compared with every seed, which would block the server with a playlist of a thousand tracks */
const MAX_SEEDS = 50
/** Otherwise a mixed playlist can get a whole album of the artist whose songs are the most alike */
const MAX_PER_ARTIST = 3

/** The vector as it is stored (a signed byte per number), with a length of 1 */
function readVector(bytes: Buffer) {
	const vector = Float32Array.from(new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length))
	const length = Math.hypot(...vector) || 1
	return vector.map(value => value / length)
}

function dotProduct(a: Float32Array, b: Float32Array) {
	let sum = 0
	for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!
	return sum
}

/** @returns tracks from the most similar, without the seeds. None if the seeds have not been measured yet. */
export async function getSimilarTracks(seedIds: string[], count: number) {
	const allSeeds = await prisma.trackFeatures.findMany({
		where: { trackId: { in: seedIds }, vector: { not: null } },
		select: { model: true, vector: true, track: { select: { simplified: true, artistId: true } } },
	})
	if (!allSeeds.length) return []
	// vectors made by different versions of the model cannot be compared
	const { model } = allSeeds[0]!
	const step = Math.max(1, allSeeds.length / MAX_SEEDS)
	const seeds = Array.from({ length: Math.min(allSeeds.length, MAX_SEEDS) }, (_, i) => allSeeds[Math.floor(i * step)]!)
		.filter(seed => seed.model === model)
		.map(seed => readVector(seed.vector!))

	const candidates = await prisma.trackFeatures.findMany({
		where: {
			model,
			vector: { not: null },
			trackId: { notIn: seedIds },
			track: { file: { is: { duration: { gt: MIN_DURATION_SECONDS } } } },
		},
		select: { trackId: true, vector: true },
	})
	const ranked = candidates
		.map(({ trackId, vector }) => {
			const candidate = readVector(vector!)
			const closest = seeds.map(seed => dotProduct(seed, candidate)).sort((a, b) => b - a).slice(0, CLOSEST_SEEDS)
			return { trackId, similarity: closest.reduce((sum, value) => sum + value, 0) / closest.length }
		})
		.sort((a, b) => b.similarity - a.similarity)
		// a lot more than needed, because many are left out below
		.slice(0, count * 20)

	const tracks = await prisma.track.findMany({
		where: { id: { in: ranked.map(({ trackId }) => trackId) } },
		select: {
			id: true,
			name: true,
			simplified: true,
			artist: { select: { id: true, name: true } },
			album: { select: { id: true, name: true } },
		},
	})
	const byId = new Map(tracks.map(track => [track.id, track]))
	// nothing sounds more like a song than the same song on another album
	const perArtist = new Map<string, number>()
	const songs = new Set(allSeeds.map(({ track }) => `${track.artistId} ${track.simplified}`))
	return ranked
		.flatMap(({ trackId }) => {
			const track = byId.get(trackId)
			if (!track) return []
			const song = `${track.artist?.id ?? null} ${track.simplified}`
			if (songs.has(song)) return []
			songs.add(song)
			if (track.artist) {
				const others = perArtist.get(track.artist.id) ?? 0
				if (others === MAX_PER_ARTIST) return []
				perArtist.set(track.artist.id, others + 1)
			}
			const { id, name, artist, album } = track
			return [{ id, name, artist, album }]
		})
		.slice(0, count)
}
