// @ts-check
import assert from "node:assert/strict"
import test from "node:test"
import { FEATURES } from "../src/components/Suggestions/ByTrait/dictionaries.ts"
import { SOUNDS, TEMPLATES, findTemplate, makeTitle } from "../src/components/Suggestions/ByTrait/titles.ts"

/** Everything that can be selected @type {Record<string, string>[]} */
const selections = Object.entries(FEATURES)
	.reduce((all, [trait, values]) => all.flatMap((selection) => [
		selection,
		...Object.keys(values).map((value) => ({ ...selection, [trait]: value })),
	]), /** @type {Record<string, string>[]} */([{}]))
	.filter((selection) => Object.keys(selection).length > 0)

test("every selection has its own short title", () => {
	assert.equal(selections.length, 3887)
	const titles = new Set()
	for (const selection of selections) {
		const name = JSON.stringify(selection)
		assert.ok(findTemplate(selection), `no template for ${name}`)
		const title = makeTitle(selection, "albums")
		assert.doesNotMatch(title, /[{}]|undefined|\s\s|^\s|\s$/, name)
		assert.doesNotMatch(title, /\b(?!to\b)(\w+)\b.* \1\b/i, `repeated word in "${title}" for ${name}`)
		assert.ok(title.length <= 55, `"${title}" is too long for ${name}`)
		assert.ok(!titles.has(title), `"${title}" is not only for ${name}`)
		titles.add(title)
	}
})

test("every template is used", () => {
	const used = new Set(selections.map((selection) => findTemplate(selection)?.template))
	assert.deepEqual(TEMPLATES.filter((template) => !used.has(template)), [])
})

test("what the template doesn't say goes in its slots", () => {
	assert.equal(makeTitle({ danceability: "1" }, "tracks"), "Tracks with infectious beats")
	assert.equal(makeTitle({ danceability: "1", acousticness: "1", liveness: "1" }, "albums"), "Unplugged albums with infectious beats")
	assert.equal(makeTitle({ energy: "0", valence: "0", acousticness: "1", liveness: "1", instrumentalness: "1" }, "tracks"), "Lonesome live instrumental ballads")
	assert.equal(
		makeTitle({ danceability: "1", energy: "0", acousticness: "1", instrumentalness: "0", liveness: "1", valence: "1", speechiness: "0" }, "tracks"),
		"Light-footed soulful unplugged tracks"
	)
})

test("some settings and voices have their own words", () => {
	for (const { traits, description } of SOUNDS) {
		assert.equal(makeTitle({ ...traits, energy: "0" }, "tracks"), `Unhurried ${description} tracks`)
	}
	// even when the template already implies a part of them
	assert.equal(
		makeTitle({ energy: "0", valence: "0", acousticness: "1", liveness: "1", speechiness: "0.8" }, "tracks"),
		"Lonesome open-mic ballads"
	)
})
