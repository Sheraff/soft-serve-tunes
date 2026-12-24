import type { FEATURES } from "./dictionaries"

type Features = typeof FEATURES
type Selection = { [key in keyof Features]?: keyof Features[key] }
/** Every value of a feature, and "any" for when it isn't selected */
type ValueOf<key extends keyof Features> = keyof Features[key] | "any"

/**
 * What's selected of acousticness and liveness. The word for a pair should *be*
 * the pair ("amplified" is live and electric), not only go well with it, and be
 * a word people use about music, not a measurement ("fully produced").
 */
const SETTINGS: Record<ValueOf<"acousticness">, Record<ValueOf<"liveness">, string>> = {
	"any": { "any": "", "0": "studio", "1": "live" },
	"0": { "any": "electric", "0": "hi-fi", "1": "amplified" },
	"1": { "any": "acoustic", "0": "stripped-back", "1": "unplugged" },
}

/**
 * What's selected of instrumentalness and speechiness, by the same rule, placed
 * around the setting: "soulful unplugged", but "unplugged instrumental".
 */
const VOICES: Record<ValueOf<"instrumentalness">, Record<ValueOf<"speechiness">, string>> = {
	"any": { "any": "{{setting}}", "0": "melodic {{setting}}", "0.4": "lyrical {{setting}}", "0.8": "{{setting}} spoken word" },
	"0": { "any": "{{setting}} vocal", "0": "soulful {{setting}}", "0.4": "{{setting}} sing-along", "0.8": "{{setting}} storytelling" },
	"0.5": { "any": "musical {{setting}}", "0": "hummable {{setting}}", "0.4": "songlike {{setting}}", "0.8": "poetic {{setting}}" },
	"1": { "any": "{{setting}} instrumental", "0": "wordless {{setting}}", "0.4": "{{setting}} chanted", "0.8": "{{setting}} narrated" },
}

/** When there's a better way to say exactly this setting with exactly this voice */
export const SOUNDS: { traits: Selection, description: string }[] = [
	{ traits: { acousticness: "1", liveness: "1", instrumentalness: "0", speechiness: "0.4" }, description: "campfire sing-along" },
	{ traits: { acousticness: "0", liveness: "1", instrumentalness: "0", speechiness: "0.4" }, description: "stadium sing-along" },
	{ traits: { acousticness: "1", liveness: "1", speechiness: "0.8" }, description: "open-mic" },
	{ traits: { acousticness: "1", liveness: "1", instrumentalness: "0", speechiness: "0.8" }, description: "fireside storytelling" },
	{ traits: { acousticness: "0", liveness: "1", instrumentalness: "1" }, description: "jam session" },
	{ traits: { acousticness: "1", liveness: "0", instrumentalness: "1" }, description: "chamber" },
	{ traits: { acousticness: "0", instrumentalness: "1", speechiness: "0.4" }, description: "sampled" },
	{ traits: { acousticness: "0", liveness: "0", instrumentalness: "1", speechiness: "0.4" }, description: "collaged" },
]

function getSetting (selection: Selection) {
	return SETTINGS[selection.acousticness ?? "any"][selection.liveness ?? "any"]
}

/**
 * The setting and the voice. `SOUNDS` are looked up in the whole selection, as
 * they still work when the template implies a part of them ("Lonesome
 * open-mic ballads"), and the rest is only what the template doesn't say.
 */
function getSound (selection: Selection, rest: Selection) {
	const special = SOUNDS.find(({ traits }) => SLOTS.sound.every(key => traits[key] === selection[key]))
	if (special) return special.description
	return VOICES[rest.instrumentalness ?? "any"][rest.speechiness ?? "any"].replace("{{setting}}", getSetting(rest))
}

/** Which features each slot of a template takes care of */
const SLOTS = {
	setting: ["acousticness", "liveness"],
	sound: ["acousticness", "liveness", "instrumentalness", "speechiness"],
} as const

/**
 * A template can be used when all its `traits` are selected, and it has a slot
 * for everything else that is: `{{setting}}` for acousticness and liveness,
 * `{{sound}}` for those and instrumentalness and speechiness. Danceability,
 * energy and valence have no slot, so there must be a template for each of
 * their combinations, with `{{sound}}`.
 *
 * The template with the most `traits` wins, then the first in the list.
 *
 * Titles describe the music itself (how it sounds, moves, is built), as one
 * natural sentence. Not a scene around it, not a joke, and not when to listen
 * ("for a ...", "to ... to"): those sound like a streaming service.
 */
export const TEMPLATES: { traits: Selection, description: string }[] = [
	// no mood
	{ traits: {}, description: "{{sound}} {{type}}" },
	{ traits: { speechiness: "0.4" }, description: "{{type}} with the best flow" },
	{ traits: { liveness: "0" }, description: "{{type}} recorded in a studio" },
	{ traits: { liveness: "1" }, description: "{{type}} performed live" },
	{ traits: { instrumentalness: "0" }, description: "Minimalist {{type}}" },
	{ traits: { instrumentalness: "1" }, description: "Atmospheric {{type}}" },

	// every mood
	{ traits: { danceability: "0" }, description: "Off-kilter {{sound}} {{type}}" },
	{ traits: { danceability: "1" }, description: "{{sound}} {{type}} with infectious beats" },
	{ traits: { energy: "0" }, description: "Unhurried {{sound}} {{type}}" },
	{ traits: { energy: "1" }, description: "{{sound}} {{type}} at full tilt" },
	{ traits: { valence: "0" }, description: "Brooding {{sound}} {{type}}" },
	{ traits: { valence: "1" }, description: "Buoyant {{sound}} {{type}}" },
	{ traits: { danceability: "0", energy: "0" }, description: "Meandering {{sound}} {{type}}" },
	{ traits: { danceability: "0", energy: "1" }, description: "Frantic {{sound}} {{type}}" },
	{ traits: { danceability: "1", energy: "0" }, description: "Swaying {{sound}} {{type}}" },
	{ traits: { danceability: "1", energy: "1" }, description: "{{sound}} {{type}} with a pounding beat" },
	{ traits: { danceability: "0", valence: "0" }, description: "{{sound}} {{type}} coming undone" },
	{ traits: { danceability: "0", valence: "1" }, description: "Giddy {{sound}} {{type}}" },
	{ traits: { danceability: "1", valence: "0" }, description: "{{sound}} {{type}} with a dark groove" },
	{ traits: { danceability: "1", valence: "1" }, description: "{{sound}} {{type}} that strut" },
	{ traits: { energy: "0", valence: "0" }, description: "{{sound}} {{type}} with a quiet ache" },
	{ traits: { energy: "0", valence: "1" }, description: "Easygoing {{sound}} {{type}}" },
	{ traits: { energy: "1", valence: "0" }, description: "{{sound}} {{type}} that seethe" },
	{ traits: { energy: "1", valence: "1" }, description: "Exuberant {{sound}} {{type}}" },
	{ traits: { danceability: "0", energy: "0", valence: "0" }, description: "Softly unravelling {{sound}} {{type}}" },
	{ traits: { danceability: "0", energy: "0", valence: "1" }, description: "Warm {{sound}} {{type}} in loose time" },
	{ traits: { danceability: "0", energy: "1", valence: "0" }, description: "{{sound}} {{type}} in a dark frenzy" },
	{ traits: { danceability: "0", energy: "1", valence: "1" }, description: "Riotous {{sound}} {{type}}" },
	{ traits: { danceability: "1", energy: "0", valence: "0" }, description: "{{sound}} {{type}} with a wistful sway" },
	{ traits: { danceability: "1", energy: "0", valence: "1" }, description: "Light-footed {{sound}} {{type}}" },
	{ traits: { danceability: "1", energy: "1", valence: "0" }, description: "{{sound}} {{type}} with a punishing beat" },
	{ traits: { danceability: "1", energy: "1", valence: "1" }, description: "{{sound}} {{type}} with a joyful stomp" },

	// better titles for some combinations
	{ traits: { acousticness: "0", energy: "1" }, description: "Overdriven {{sound}} {{type}}" },
	{ traits: { acousticness: "0", energy: "1", danceability: "1" }, description: "{{sound}} {{type}} with driving riffs" },
	{ traits: { acousticness: "0", energy: "1", valence: "1" }, description: "{{sound}} {{type}}, all fuzz and grins" },
	{ traits: { acousticness: "0", energy: "1", valence: "0" }, description: "{{sound}} {{type}} that snarl" },
	{ traits: { acousticness: "1", energy: "0", valence: "0" }, description: "Lonesome {{sound}} ballads" },
	{ traits: { acousticness: "1", energy: "0", valence: "0", danceability: "0" }, description: "Frayed {{sound}} ballads" },
	{ traits: { acousticness: "1", energy: "0", valence: "0", danceability: "1" }, description: "{{sound}} ballads with a wistful swing" },
	{ traits: { danceability: "1", speechiness: "0.8" }, description: "{{setting}} {{type}} spoken over a beat" },
	{ traits: { danceability: "1", energy: "1", valence: "1", speechiness: "0" }, description: "{{setting}} {{type}} with hooks and glitter" },
	{ traits: { danceability: "1", energy: "1", valence: "1", liveness: "1" }, description: "Rollicking {{sound}} {{type}}" },
	{ traits: { danceability: "1", energy: "1", valence: "1", acousticness: "0", instrumentalness: "0" }, description: "{{setting}} {{type}} with soaring choruses" },
	{ traits: { energy: "0", valence: "1", acousticness: "0", instrumentalness: "0" }, description: "{{setting}} {{type}} with warm, soft vocals" },
	{ traits: { energy: "0", valence: "0", acousticness: "0", instrumentalness: "1", speechiness: "0" }, description: "{{setting}} {{type}} too sad for words" },
]

/** What's selected that `traits` doesn't already say, or `null` if `traits` says something that isn't selected */
function getRest (selection: Selection, traits: Selection) {
	const rest = { ...selection }
	for (const key of Object.keys(traits) as (keyof Selection)[]) {
		if (rest[key] !== traits[key]) return null
		delete rest[key]
	}
	return rest
}

/** The template that says the most of what's selected, with what's left for its slots */
export function findTemplate (selection: Selection) {
	let best: { template: typeof TEMPLATES[number], rest: Selection, size: number } | null = null
	for (const template of TEMPLATES) {
		const rest = getRest(selection, template.traits)
		if (!rest) continue
		const expressible: string[] = (Object.keys(SLOTS) as (keyof typeof SLOTS)[])
			.filter(slot => template.description.includes(`{{${slot}}}`))
			.flatMap(slot => SLOTS[slot])
		if (!Object.keys(rest).every(key => expressible.includes(key))) continue
		const size = Object.keys(template.traits).length
		if (!best || size > best.size) best = { template, rest, size }
	}
	return best
}

export function makeTitle (selection: Selection, type: "tracks" | "albums") {
	const found = findTemplate(selection)
	// only when a mood has no template, which the tests don't allow
	if (!found) return type === "tracks" ? "Tracks" : "Albums"
	const { template, rest } = found
	const title = template.description
		.replace("{{setting}}", getSetting(rest))
		.replace("{{sound}}", getSound(selection, rest))
		.replace("{{type}}", type)
		.replace(/\s+/g, " ")
		.trim()
	return title.charAt(0).toUpperCase() + title.slice(1)
}
