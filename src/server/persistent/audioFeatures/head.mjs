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
 * head.json has the sizes, and head.bin the numbers, all float32, in the order
 * in which they are read below. scripts/audio-features/train.py writes both.
 */

/**
 * @param {string} folder
 * @returns {Promise<(description: Float32Array) => Record<string, number>>}
 */
export async function loadHead(folder) {
	/** @type {{ features: string[], inputs: number, dimensions: number, examples: number, gamma: number, curvePoints: number }} */
	const { features, inputs, dimensions, examples, gamma, curvePoints } = JSON.parse(await readFile(join(folder, "head.json"), "utf8"))
	const bytes = await readFile(join(folder, "head.bin"))
	const all = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
	let offset = 0
	const take = (/** @type {number} */ length) => all.subarray(offset, offset += length)
	/** average of each input, and what to multiply it by afterwards */
	const means = take(inputs)
	const scales = take(inputs)
	/** largest scaled value of each input */
	const limits = take(inputs)
	const projection = take(inputs * dimensions)
	const known = take(examples * dimensions)
	const weights = take(examples * features.length)
	const averages = take(features.length)
	/** for each feature: raw predictions, then the values that they stand for */
	const curves = features.map(() => ({ from: take(curvePoints), to: take(curvePoints) }))
	if (offset !== all.length) throw new Error(`head.bin has ${all.length} numbers, but head.json needs ${offset}`)

	return function head(description) {
		if (description.length !== inputs) throw new Error(`the model expects ${inputs} numbers, received ${description.length}`)
		const projected = new Float64Array(dimensions)
		for (let i = 0; i < inputs; i++) {
			const value = Math.max(-limits[i], Math.min(limits[i], (description[i] - means[i]) * scales[i]))
			if (!Number.isFinite(value)) throw new Error("the description of the track has invalid numbers")
			for (let j = 0; j < dimensions; j++) projected[j] += value * projection[i * dimensions + j]
		}
		const sums = Array.from(averages)
		for (let example = 0; example < examples; example++) {
			let distance = 0
			for (let j = 0; j < dimensions; j++) distance += (projected[j] - known[example * dimensions + j]) ** 2
			const similarity = Math.exp(-gamma * distance)
			for (let k = 0; k < sums.length; k++) sums[k] += similarity * weights[example * sums.length + k]
		}
		return Object.fromEntries(features.map((feature, k) => [feature, followCurve(curves[k], sums[k])]))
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
