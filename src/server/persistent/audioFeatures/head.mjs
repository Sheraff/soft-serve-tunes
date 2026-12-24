// @ts-check
import { readFile } from "node:fs/promises"
import { join } from "node:path"

/*
 * Turns the description of a track (./describe.mjs) into its features.
 *
 * It compares the description with those of the tracks it was trained on, and
 * mixes their known features according to how similar they are (this is
 * "kernel ridge regression"). To keep that small and fast, descriptions are
 * first projected on fewer dimensions.
 *
 * It has several parts, which each give some of the features and have their
 * own idea of which tracks are similar: what tells that a track is live is not
 * what tells that it is happy. What the first part compares is also the best
 * way we have to find similar tracks.
 *
 * head.json has the sizes, and head.bin the numbers, all float32, in the order
 * in which they are read below. Parts can be trained on different tracks, so
 * each has its own number of `examples`. Older models have a single number for
 * all parts, next to `parts`: it is used for the parts that don't have their own.
 */

/** @typedef {{ features: Record<string, number>, vector: number[] }} Measure */

/**
 * @param {string} folder
 * @returns {Promise<(description: Float32Array) => Measure>}
 */
export async function loadHead(folder) {
	/** @type {{ inputs: number, dimensions: number, examples?: number, parts: { features: string[], logit: boolean[], inputs: number, gamma: number, examples?: number }[] }} */
	const { inputs, dimensions, examples: sharedExamples, parts } = JSON.parse(await readFile(join(folder, "head.json"), "utf8"))
	const bytes = await readFile(join(folder, "head.bin"))
	const all = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
	let position = 0
	const take = (/** @type {number} */ length) => all.subarray(position, position += length)
	const loaded = parts.map(part => {
		const examples = part.examples ?? sharedExamples
		if (examples === undefined || !Number.isInteger(examples) || examples < 1) {
			throw new Error(`head.json has an invalid number of examples for ${part.features.join(", ")}: ${examples}`)
		}
		return {
			...part,
			examples,
			offset: take(dimensions),
			/** a part can ignore the end of the description */
			projection: take(part.inputs * dimensions),
			known: take(examples * dimensions),
			weights: take(examples * part.features.length),
			averages: take(part.features.length),
		}
	})
	if (position !== all.length) throw new Error(`head.bin has ${all.length} numbers, but head.json needs ${position}`)

	return function head(description) {
		if (description.length !== inputs) throw new Error(`the model expects ${inputs} numbers, received ${description.length}`)
		if (!description.every(Number.isFinite)) throw new Error("the description of the track has invalid numbers")
		/** @type {Measure} */
		const result = { features: {}, vector: [] }
		for (const part of loaded) {
			const projected = Float64Array.from(part.offset, value => -value)
			for (let i = 0; i < part.inputs; i++) {
				for (let j = 0; j < dimensions; j++) projected[j] += description[i] * part.projection[i * dimensions + j]
			}
			const sums = Array.from(part.averages)
			for (let example = 0; example < part.examples; example++) {
				let squares = 0
				for (let j = 0; j < dimensions; j++) squares += (projected[j] - part.known[example * dimensions + j]) ** 2
				const distance = part.gamma * Math.sqrt(squares)
				const similarity = (1 + distance) * Math.exp(-distance)
				for (let k = 0; k < sums.length; k++) sums[k] += similarity * part.weights[example * sums.length + k]
			}
			part.features.forEach((feature, k) => {
				// features that are mostly close to 0 or 1 are predicted on a scale that gives more room to the ends
				const value = part.logit[k] ? 1 / (1 + Math.exp(-sums[k])) : sums[k]
				result.features[feature] = Math.max(0, Math.min(1, value))
			})
			if (part === loaded[0]) result.vector = toBytes(projected)
		}
		return result
	}
}

/**
 * Only the direction of the vectors is compared: rounding them to a byte per
 * number, from -127 to 127, finds the same tracks.
 * @param {Float64Array} vector
 */
function toBytes(vector) {
	const largest = vector.reduce((max, value) => Math.max(max, Math.abs(value)), 0) || 1
	return Array.from(vector, value => Math.round(value / largest * 127))
}
