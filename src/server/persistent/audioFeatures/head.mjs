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
 * what tells that it is happy.
 *
 * head.json has the sizes, and head.bin the numbers, all float32, in the order
 * in which they are read below.
 */

/**
 * @param {string} folder
 * @returns {Promise<(description: Float32Array) => Record<string, number>>}
 */
export async function loadHead(folder) {
	/** @type {{ inputs: number, dimensions: number, examples: number, curvePoints: number, parts: { features: string[], inputs: number, gamma: number }[] }} */
	const { inputs, dimensions, examples, curvePoints, parts } = JSON.parse(await readFile(join(folder, "head.json"), "utf8"))
	const bytes = await readFile(join(folder, "head.bin"))
	const all = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
	let position = 0
	const take = (/** @type {number} */ length) => all.subarray(position, position += length)
	const loaded = parts.map(part => ({
		...part,
		offset: take(dimensions),
		/** a part can ignore the end of the description */
		projection: take(part.inputs * dimensions),
		known: take(examples * dimensions),
		weights: take(examples * part.features.length),
		averages: take(part.features.length),
		/** for each feature: raw predictions, then the values that they stand for */
		curves: part.features.map(() => ({ from: take(curvePoints), to: take(curvePoints) })),
	}))
	if (position !== all.length) throw new Error(`head.bin has ${all.length} numbers, but head.json needs ${position}`)

	return function head(description) {
		if (description.length !== inputs) throw new Error(`the model expects ${inputs} numbers, received ${description.length}`)
		if (!description.every(Number.isFinite)) throw new Error("the description of the track has invalid numbers")
		return Object.fromEntries(loaded.flatMap(part => {
			const projected = Float64Array.from(part.offset, value => -value)
			for (let i = 0; i < part.inputs; i++) {
				for (let j = 0; j < dimensions; j++) projected[j] += description[i] * part.projection[i * dimensions + j]
			}
			const sums = Array.from(part.averages)
			for (let example = 0; example < examples; example++) {
				let squares = 0
				for (let j = 0; j < dimensions; j++) squares += (projected[j] - part.known[example * dimensions + j]) ** 2
				const distance = part.gamma * Math.sqrt(squares)
				const similarity = (1 + distance) * Math.exp(-distance)
				for (let k = 0; k < sums.length; k++) sums[k] += similarity * part.weights[example * sums.length + k]
			}
			return part.features.map((feature, k) => [feature, followCurve(part.curves[k], sums[k])])
		}))
	}
}

/**
 * Raw predictions are shy: they rarely reach the lowest and highest values.
 * The curve stretches them, so that our features spread like the ones of
 * Spotify, and tracks measured by either can be ranked together.
 * @param {{ from: Float32Array, to: Float32Array }} curve both in ascending order
 * @param {number} value
 */
function followCurve({ from, to }, value) {
	const last = from.length - 1
	if (value <= from[0]) return to[0]
	if (value >= from[last]) return to[last]
	const next = from.findIndex(point => point > value)
	const ratio = (value - from[next - 1]) / (from[next] - from[next - 1])
	return to[next - 1] + ratio * (to[next] - to[next - 1])
}
