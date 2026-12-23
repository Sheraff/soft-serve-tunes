// @ts-check
import { execFile, spawn } from "node:child_process"
import { createReadStream } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"
import { BANDS, SAMPLE_RATE, melSpectrogram } from "./spectrogram.mjs"

// onnxruntime sends usage data to Microsoft, unless this is set before it loads
process.env.ORT_DISABLE_TELEMETRY = "1"
const { default: ort } = await import("onnxruntime-node")

/*
 * Turns an audio file into a long list of numbers that describes how it
 * sounds. The model's head (./head.mjs) then turns those numbers into the features we
 * want. The head only understands descriptions made exactly like the ones it
 * was trained on: after any change here, train it again (see the README).
 */

/** Longer files (mixes, podcasts...) are only listened to up to here */
const MAX_SECONDS = 30 * 60
const MIN_SECONDS = 5

/** The encoder listens to 30s at a time, and to 3 such windows spread over the track */
const WINDOWS = 3
const WINDOW_FRAMES = 1876
const WINDOW_SAMPLES = WINDOW_FRAMES * 256
/** Normalization that the encoder was trained with */
const MEL_MEAN = 2.06755686098554
const MEL_SCALE = 2 * 1.268292820667291

/** The edges encoder listens to patches of 2s: the first and the last ones of the track */
const PATCH_FRAMES = 128
const EDGE_PATCHES = 4

const INT_16 = 32768

/** The problem is the file itself, any other error could happen with all files */
export class UnreadableFile extends Error { }

/** Fails if ffmpeg is missing or cannot start */
export async function checkDecoder() {
	await promisify(execFile)("ffmpeg", ["-version"])
}

/**
 * @param {string} path
 * @returns {Promise<Float32Array>} mono samples at SAMPLE_RATE
 */
export async function decode(path) {
	const { bytes, errors } = await runDecoder(path)
	const samples = new Float32Array(bytes.length >> 1)
	if (samples.length < MIN_SECONDS * SAMPLE_RATE) {
		// throws if the disk is the problem
		for await (const _ of createReadStream(path));
		throw new UnreadableFile(`only ${(samples.length / SAMPLE_RATE).toFixed(1)}s of audio could be read. ${errors.slice(0, 300)}`.trim())
	}
	for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(i * 2) / INT_16
	return samples
}

/**
 * @param {string} path
 * @returns {Promise<{ bytes: Buffer, errors: string }>}
 */
function runDecoder(path) {
	return new Promise((resolve, reject) => {
		const ffmpeg = spawn("ffmpeg", [
			"-nostdin", "-v", "error",
			"-threads", "1", "-filter_threads", "1",
			"-t", String(MAX_SECONDS),
			"-i", path,
			"-map", "0:a:0", "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "s16le", "-",
		], { stdio: ["ignore", "pipe", "pipe"] })
		/** @type {Buffer[]} */
		const chunks = []
		let errors = ""
		ffmpeg.stdout.on("data", chunk => chunks.push(chunk))
		ffmpeg.stderr.on("data", chunk => {
			if (errors.length < 1000) errors += chunk
		})
		ffmpeg.on("error", reject)
		ffmpeg.on("close", (_, signal) => {
			// for example when the system has no memory left
			if (signal) reject(new Error(`ffmpeg was stopped by ${signal}`))
			// an exit code is fine: damaged files give errors, but often also most of their audio
			else resolve({ bytes: Buffer.concat(chunks), errors })
		})
	})
}

/** @param {ArrayLike<number>} values */
function meanAndDeviation(values) {
	let sum = 0
	let squares = 0
	for (let i = 0; i < values.length; i++) {
		sum += values[i]
		squares += values[i] ** 2
	}
	const mean = sum / values.length
	return [mean, Math.sqrt(Math.max(0, squares / values.length - mean ** 2))]
}

/**
 * @param {Float64Array} sorted
 * @param {number} ratio
 */
const quantile = (sorted, ratio) => sorted[Math.round(ratio * (sorted.length - 1))]

/**
 * Loudness and its variations, in blocks of 0.1s
 * @param {Float32Array} samples
 */
function describeLoudness(samples) {
	const size = SAMPLE_RATE / 10
	const blocks = new Float64Array(Math.floor(samples.length / size))
	let total = 0
	let peak = 0
	for (let block = 0; block < blocks.length; block++) {
		let energy = 0
		for (let i = block * size; i < (block + 1) * size; i++) {
			energy += samples[i] ** 2
			peak = Math.max(peak, Math.abs(samples[i]))
		}
		total += energy
		blocks[block] = 20 * Math.log10(Math.sqrt(energy / size) + 1e-6)
	}
	const stats = meanAndDeviation(blocks)
	blocks.sort()
	return [
		20 * Math.log10(Math.sqrt(total / (blocks.length * size)) + 1e-6),
		peak,
		...stats,
		...[0.05, 0.25, 0.5, 0.75, 0.95].map(ratio => quantile(blocks, ratio)),
	]
}

/**
 * Average and variation of every band, and how strongly new sounds start
 * @param {Float32Array} mel
 */
function describeSpectrogram(mel) {
	const frames = mel.length / BANDS
	const onsets = new Float64Array(frames - 1)
	const sums = new Float64Array(BANDS)
	const squares = new Float64Array(BANDS)
	for (let frame = 0; frame < frames; frame++) {
		for (let band = 0; band < BANDS; band++) {
			const value = mel[frame * BANDS + band]
			sums[band] += value
			squares[band] += value ** 2
			if (frame > 0) onsets[frame - 1] += Math.max(0, value - mel[(frame - 1) * BANDS + band]) / BANDS
		}
	}
	const means = sums.map(sum => sum / frames)
	const deviations = squares.map((square, band) => Math.sqrt(Math.max(0, square / frames - means[band] ** 2)))
	const onsetStats = meanAndDeviation(onsets)
	onsets.sort()
	return [
		...onsetStats,
		...[0.5, 0.9, 0.99].map(ratio => quantile(onsets, ratio)),
		...means,
		...deviations,
	]
}

/**
 * For each layer of the encoder: its two summary tokens, then the average and
 * the variation of all the other tokens. Averaged over the windows.
 * @param {Encoder} encoder
 * @param {Float32Array} samples
 */
async function describeMusic(encoder, samples) {
	/** @type {Float64Array | undefined} */
	let result
	for (let i = 0; i < WINDOWS; i++) {
		const start = Math.floor(Math.max(0, samples.length - WINDOW_SAMPLES) * (i + 0.5) / WINDOWS)
		const mel = melSpectrogram(samples.subarray(start, start + WINDOW_SAMPLES))
		// what is missing from a track shorter than the window is silence
		const input = new Float32Array(WINDOW_FRAMES * BANDS)
		input.set(mel.subarray(0, input.length))
		for (let j = 0; j < input.length; j++) input[j] = (input[j] - MEL_MEAN) / MEL_SCALE
		const outputs = await encoder.run({ [encoder.inputNames[0]]: new ort.Tensor("float32", input, [1, WINDOW_FRAMES, BANDS]) })
		let offset = 0
		for (const name of encoder.outputNames) {
			const { data, dims } = outputs[name]
			const values = /** @type {Float32Array} */ (data)
			const [, tokens, size] = dims
			result ||= new Float64Array(encoder.outputNames.length * 4 * size)
			for (let k = 0; k < size; k++) {
				let sum = 0
				let squares = 0
				for (let token = 2; token < tokens; token++) {
					const value = values[token * size + k]
					sum += value
					squares += value ** 2
				}
				const mean = sum / (tokens - 2)
				result[offset + k] += values[k] / WINDOWS
				result[offset + size + k] += values[size + k] / WINDOWS
				result[offset + size * 2 + k] += mean / WINDOWS
				result[offset + size * 3 + k] += Math.sqrt(Math.max(0, squares / (tokens - 2) - mean ** 2)) / WINDOWS
			}
			offset += size * 4
		}
	}
	return /** @type {Float64Array} */ (result)
}

/**
 * How the track starts, then how it ends. This is mostly where the audience of
 * a live recording can be heard, and the other encoder doesn't listen there.
 * @param {Encoder} encoder
 * @param {Float32Array} mel
 */
async function describeEdges(encoder, mel) {
	const size = PATCH_FRAMES * BANDS
	const patches = Math.floor(mel.length / size)
	const count = Math.min(EDGE_PATCHES, patches)
	/** @type {number[]} */
	const result = []
	for (const first of [0, patches - count]) {
		const input = mel.slice(first * size, (first + count) * size)
		const { embeddings } = await encoder.run({ melspectrogram: new ort.Tensor("float32", input, [count, PATCH_FRAMES, BANDS]) }, ["embeddings"])
		const values = /** @type {Float32Array} */ (embeddings.data)
		const length = values.length / count
		for (let i = 0; i < length; i++) {
			let sum = 0
			for (let patch = 0; patch < count; patch++) sum += values[patch * length + i]
			result.push(sum / count)
		}
	}
	return result
}

/**
 * @typedef {import("onnxruntime-node").InferenceSession} Encoder
 * @typedef {{ music: Encoder, edges: Encoder }} Encoders
 */

/**
 * @param {string} folder of the model
 * @param {number} threads
 * @returns {Promise<Encoders>}
 */
export async function loadEncoders(folder, threads) {
	const load = (/** @type {string} */ file) => ort.InferenceSession.create(
		join(folder, file),
		{ executionProviders: ["cpu"], intraOpNumThreads: threads, interOpNumThreads: 1 }
	)
	const [music, edges] = await Promise.all([load("encoder.onnx"), load("edges.onnx")])
	return { music, edges }
}

/**
 * @param {Encoders} encoders
 * @param {string} path of an audio file
 * @returns {Promise<Float32Array>}
 */
export async function describe({ music, edges }, path) {
	const samples = await decode(path)
	const mel = melSpectrogram(samples)
	const parts = [
		describeLoudness(samples),
		describeSpectrogram(mel),
		await describeMusic(music, samples),
		await describeEdges(edges, mel),
	]
	const description = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0))
	let offset = 0
	for (const part of parts) {
		description.set(part, offset)
		offset += part.length
	}
	return description
}
