/** Only when nothing else is close */
const MAX_PER_ARTIST = 3

type Candidate = {
	id: string
	simplified: string
	artist: { id: string } | null
}

/** The same song is often on several albums */
export function songKey({ id, simplified, artist }: Candidate) {
	return artist ? `${artist.id} ${simplified}` : id
}

/**
 * Picks the closest tracks, but aims for one per artist: every other track of
 * the same artist counts as if it was further by `costPerRepeat`. So it is only
 * picked when the tracks of new artists start to be too far. A song is never
 * picked twice.
 * @param ranked from the closest
 * @param excludedSongs from `songKey`
 */
export function pickVariedTracks<T extends Candidate>(
	ranked: { track: T, distance: number }[],
	count: number,
	costPerRepeat: number,
	excludedSongs: Iterable<string> = [],
): T[] {
	const songs = new Set(excludedSongs)
	const perArtist = new Map<string, number>()
	const kept: { track: T, distance: number }[] = []
	for (const { track, distance } of ranked) {
		const song = songKey(track)
		if (songs.has(song)) continue
		songs.add(song)
		const artist = track.artist?.id ?? song
		const others = perArtist.get(artist) ?? 0
		if (others === MAX_PER_ARTIST) continue
		perArtist.set(artist, others + 1)
		kept.push({ track, distance: distance + others * costPerRepeat })
	}
	return kept
		.sort((a, b) => a.distance - b.distance)
		.slice(0, count)
		.map(({ track }) => track)
}
