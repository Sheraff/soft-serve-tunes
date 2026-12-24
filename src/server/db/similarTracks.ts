import { prisma } from "server/db/client"
import { MIN_DURATION_SECONDS } from "server/db/trackTraits"

/*
 * Finds tracks that sound like others. The model that measures tracks (see
 * "Audio features" in the README) also gives each a vector, and tracks that
 * sound alike have vectors with similar directions. This says a lot more than
 * the 7 traits: the instruments, the voice, the genre...
 */

/**
 * What the seeds have in common counts more than what they disagree on. This
 * limits how much, compared to how varied the library is: with 0.3, up to 4
 * times more than something on which the seeds are as varied as the library.
 * Lower is better for playlists that are a mix, higher for a single theme.
 */
const MIN_VARIANCE = 0.3
/** Otherwise a playlist can get a whole album of the same artist */
const MAX_PER_ARTIST = 3

/** The vector as it is stored (a signed byte per number), with a length of 1 */
function readVector(bytes: Buffer) {
	const vector = Float32Array.from(new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length))
	const length = Math.hypot(...vector) || 1
	return vector.map(value => value / length)
}

/** Average and variance of each number of the vectors */
function getSpread(vectors: Float32Array[]) {
	const size = vectors[0]?.length ?? 0
	const average = new Float64Array(size)
	const variance = new Float64Array(size)
	for (const vector of vectors) {
		for (let i = 0; i < size; i++) average[i] += vector[i]! / vectors.length
	}
	for (const vector of vectors) {
		for (let i = 0; i < size; i++) variance[i] += (vector[i]! - average[i]!) ** 2 / vectors.length
	}
	return { average, variance }
}

/** @returns tracks from the most similar, without the seeds. None if the seeds have not been measured yet. */
export async function getSimilarTracks(seedIds: string[], count: number) {
	const seeds = await prisma.track.findMany({
		where: { id: { in: seedIds } },
		select: { simplified: true, artistId: true, features: { select: { model: true, vector: true } } },
	})
	const measured = seeds.flatMap(({ features }) => features?.vector ? [{ model: features.model, vector: features.vector }] : [])
	if (!measured.length) return []
	// Vectors made by different versions of the model cannot be compared. Once sorted, the version of most seeds is in the middle.
	const model = measured.map(seed => seed.model).sort()[measured.length >> 1]!
	const playlist = getSpread(measured.filter(seed => seed.model === model).map(seed => readVector(seed.vector)))

	const candidates = (await prisma.trackFeatures.findMany({
		where: {
			model,
			vector: { not: null },
			trackId: { notIn: seedIds },
			track: { file: { is: { duration: { gt: MIN_DURATION_SECONDS } } } },
		},
		select: { trackId: true, vector: true },
	})).map(({ trackId, vector }) => ({ trackId, vector: readVector(vector!) }))
	const library = getSpread(candidates.map(({ vector }) => vector))
	const weights = library.variance.map((variance, i) => variance / (playlist.variance[i]! + MIN_VARIANCE * variance) || 0)

	const ranked = candidates
		.map(({ trackId, vector }) => {
			let distance = 0
			for (let i = 0; i < weights.length; i++) distance += weights[i]! * (vector[i]! - playlist.average[i]!) ** 2
			return { trackId, distance }
		})
		.sort((a, b) => a.distance - b.distance)
		// a lot more than needed, because many are left out below
		.slice(0, count * 40)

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
	const perArtist = new Map<string, number>()
	// nothing sounds more like a song than the same song on another album
	const songs = new Set(seeds.map(({ artistId, simplified }) => `${artistId} ${simplified}`))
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
