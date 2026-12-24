// @ts-check
import assert from "node:assert/strict"
import test from "node:test"
import { pickVariedTracks, songKey } from "../src/server/db/variedTracks.ts"

/** @param {string} id @param {string | null} artist @param {string} [simplified] */
const track = (id, artist, simplified = id) => ({ id, simplified, artist: artist ? { id: artist } : null })
/** @param {ReturnType<typeof track>[]} tracks */
const ids = (tracks) => tracks.map(({ id }) => id).join(" ")

test("artists are repeated only when others are too far", () => {
	const ranked = [
		{ track: track("a1", "a"), distance: 0 },
		{ track: track("a2", "a"), distance: 0 },
		{ track: track("a3", "a"), distance: 0 },
		{ track: track("a4", "a"), distance: 0 },
		{ track: track("b1", "b"), distance: 1.5 },
		{ track: track("c1", "c"), distance: 9 },
	]
	assert.equal(ids(pickVariedTracks(ranked, 4, 1)), "a1 a2 b1 a3")
	assert.equal(ids(pickVariedTracks(ranked, 2, 2)), "a1 b1")
	assert.equal(ids(pickVariedTracks(ranked, 9, 1)), "a1 a2 b1 a3 c1", "never 4 of the same")
})

test("a song is picked once", () => {
	const ranked = [
		{ track: track("1", "a", "song"), distance: 0 },
		{ track: track("2", "a", "song"), distance: 0 },
		{ track: track("3", "b", "song"), distance: 0 },
		{ track: track("4", null, "song"), distance: 0 },
		{ track: track("5", null, "song"), distance: 0 },
	]
	assert.equal(ids(pickVariedTracks(ranked, 9, 1)), "1 3 4 5", "we can't tell without an artist")
	assert.equal(ids(pickVariedTracks(ranked, 9, 1, [songKey(track("6", "b", "song"))])), "1 4 5")
})
