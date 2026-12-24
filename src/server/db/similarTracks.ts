import { prisma } from "server/db/client"
import { MIN_DURATION_SECONDS } from "server/db/trackTraits"
import { pickVariedTracks, songKey } from "server/db/variedTracks"

/*
 * Finds tracks that would fit in a playlist, mostly by how they sound. The
 * model that measures tracks (see "Audio features" in the README) also gives
 * each a vector, and tracks that sound alike have vectors with similar
 * directions. This says a lot more than the 7 traits: the instruments, the
 * voice, the style... The genres of the tracks and of their artists help too.
 *
 * All the numbers below were chosen by hiding tracks of real playlists, and
 * counting how many were found again.
 */

/**
 * What the seeds have in common counts more than what they disagree on. This
 * limits how much, compared to how varied the library is: with 0.3, up to 4
 * times more than something on which the seeds are as varied as the library.
 * Lower is better for playlists that are a mix, higher for a single theme.
 */
const MIN_VARIANCE = 0.3
/** How much the genres count, compared to the sound */
const GENRES_WEIGHT = 0.3
/** The genres of an artist say less about a track than its own */
const ARTIST_GENRE = 0.7
/** See `pickVariedTracks`. Like the distances, relative to how varied the library is. */
const COST_PER_REPEAT = 0.2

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

/** How far each value is from the average, relative to how varied they are */
function standardize(values: number[]) {
	const average = values.reduce((sum, value) => sum + value, 0) / values.length
	const deviation = Math.sqrt(values.reduce((sum, value) => sum + (value - average) ** 2, 0) / values.length)
	return values.map(value => deviation ? (value - average) / deviation : 0)
}

/** @returns a function that says how much a track has the same genres as the seeds, from 0 to 1. Rare genres count more. */
async function compareGenres(seedIds: string[]) {
	const tracks = await prisma.$queryRaw<{ id: string, own: string[], artist: string[] }[]>`
		SELECT
			tracks.id,
			ARRAY(SELECT "A" FROM public."_GenreToTrack" WHERE "B" = tracks.id) AS own,
			ARRAY(SELECT "B" FROM public."_ArtistToGenre" WHERE "A" = tracks."artistId") AS artist
		FROM public."Track" tracks
	`
	const byTrack = new Map(tracks.map(({ id, own, artist }) => [
		id,
		new Map<string, number>([...artist.map(genre => [genre, ARTIST_GENRE] as const), ...own.map(genre => [genre, 1] as const)]),
	]))
	const frequency = new Map<string, number>()
	for (const genres of byTrack.values()) {
		for (const genre of genres.keys()) frequency.set(genre, (frequency.get(genre) ?? 0) + 1)
	}
	for (const genres of byTrack.values()) {
		for (const [genre, value] of genres) genres.set(genre, value * Math.log(tracks.length / frequency.get(genre)!))
		const length = Math.hypot(...genres.values()) || 1
		for (const [genre, value] of genres) genres.set(genre, value / length)
	}
	const playlist = new Map<string, number>()
	for (const id of seedIds) {
		for (const [genre, value] of byTrack.get(id) ?? []) playlist.set(genre, (playlist.get(genre) ?? 0) + value / seedIds.length)
	}
	return (id: string) => {
		let similarity = 0
		for (const [genre, value] of byTrack.get(id) ?? []) similarity += value * (playlist.get(genre) ?? 0)
		return similarity
	}
}

/** @returns tracks from the closest, without the seeds. None if the seeds have not been measured yet. */
export async function getSimilarTracks(seedIds: string[], count: number) {
	const seeds = await prisma.track.findMany({
		where: { id: { in: seedIds } },
		select: { id: true, simplified: true, artist: { select: { id: true } }, features: { select: { model: true, vector: true } } },
	})
	const measured = seeds.flatMap(({ features }) => features?.vector ? [{ model: features.model, vector: features.vector }] : [])
	if (!measured.length) return []
	// Vectors made by different versions of the model cannot be compared. Once sorted, the version of most seeds is in the middle.
	const model = measured.map(seed => seed.model).sort()[measured.length >> 1]!
	const playlist = getSpread(measured.filter(seed => seed.model === model).map(seed => readVector(seed.vector)))

	const [genreSimilarity, rows] = await Promise.all([compareGenres(seeds.map(({ id }) => id)), prisma.trackFeatures.findMany({
		where: {
			model,
			vector: { not: null },
			trackId: { notIn: seedIds },
			track: { file: { is: { duration: { gt: MIN_DURATION_SECONDS } } } },
		},
		select: { trackId: true, vector: true },
	})])
	const candidates = rows.map(({ trackId, vector }) => ({ trackId, vector: readVector(vector!) }))
	const library = getSpread(candidates.map(({ vector }) => vector))
	const weights = library.variance.map((variance, i) => variance / (playlist.variance[i]! + MIN_VARIANCE * variance) || 0)

	const sound = standardize(candidates.map(({ vector }) => {
		let distance = 0
		for (let i = 0; i < weights.length; i++) distance += weights[i]! * (vector[i]! - playlist.average[i]!) ** 2
		return distance
	}))
	const genres = standardize(candidates.map(({ trackId }) => genreSimilarity(trackId)))
	const ranked = candidates
		.map(({ trackId }, i) => ({ trackId, distance: sound[i]! - GENRES_WEIGHT * genres[i]! }))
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
	return pickVariedTracks(
		ranked.flatMap(({ trackId, distance }) => {
			const track = byId.get(trackId)
			return track ? [{ track, distance }] : []
		}),
		count,
		COST_PER_REPEAT,
		seeds.map(songKey),
	).map(({ id, name, artist, album }) => ({ id, name, artist, album }))
}
