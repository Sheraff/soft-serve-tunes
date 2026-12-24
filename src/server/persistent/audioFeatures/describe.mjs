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
/** Decoding takes a few seconds at most. Shorter than the limit of ./index.ts, which stops this process but not ffmpeg. */
const DECODER_TIMEOUT = 2 * 60_000

/** The encoder listens to 10s at a time */
const WINDOW_FRAMES = 626
/**
 * It hears that many parts spread over the track, then how the track starts
 * and ends. Those two are described on their own: this is mostly where the
 * audience of a live recording can be heard.
 */
const SPREAD_WINDOWS = 12
/** Normalization that the encoder was trained with */
const MEL_MEAN = 2.06755686098554
const MEL_SCALE = 2 * 1.268292820667291

const INT_16 = 32768

/**
 * Exit codes of ffmpeg when the file is the problem: none, only errors while
 * decoding, invalid data, unexpected end, no audio in the file, and input error.
 * The last one can also be the disk, which is checked. Any other (no memory,
 * missing library...) could happen with a good file.
 */
const FILE_EXIT_CODES = [0, 69, 183, 187, 234, 251]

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
	const { bytes, errors, code } = await runDecoder(path)
	// even with some audio: the rest might be missing
	if (!FILE_EXIT_CODES.includes(code)) throw new Error(`ffmpeg failed with code ${code}. ${errors.slice(0, 300)}`.trim())
	const samples = new Float32Array(bytes.length >> 1)
	const isTooShort = samples.length < MIN_SECONDS * SAMPLE_RATE
	if (code !== 0 || isTooShort) {
		// throws if the disk is the problem
		for await (const _ of createReadStream(path));
	}
	if (isTooShort) {
		throw new UnreadableFile(`only ${(samples.length / SAMPLE_RATE).toFixed(1)}s of audio could be read. ${errors.slice(0, 300)}`.trim())
	}
	for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(i * 2) / INT_16
	return samples
}

/**
 * @param {string} path
 * @returns {Promise<{ bytes: Buffer, errors: string, code: number }>}
 */
function runDecoder(path) {
	return new Promise((resolve, reject) => {
		const ffmpeg = spawn("ffmpeg", [
			"-nostdin", "-v", "error",
			"-threads", "1", "-filter_threads", "1",
			"-t", String(MAX_SECONDS),
			"-i", path,
			"-map", "0:a:0", "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "s16le", "-",
		], { stdio: ["ignore", "pipe", "pipe"], timeout: DECODER_TIMEOUT, killSignal: "SIGKILL" })
		/** @type {Buffer[]} */
		const chunks = []
		let errors = ""
		ffmpeg.stdout.on("data", chunk => chunks.push(chunk))
		ffmpeg.stderr.on("data", chunk => {
			if (errors.length < 1000) errors += chunk
		})
		ffmpeg.on("error", reject)
		ffmpeg.on("close", (code, signal) => {
			// for example when the system has no memory left
			if (signal) reject(new Error(`ffmpeg was stopped by ${signal}`))
			// damaged files give errors, but often also most of their audio
			else resolve({ bytes: Buffer.concat(chunks), errors, code: code ?? 0 })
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
 * What the encoder hears in one window: its two summary tokens, then the
 * average and the variation of all the other tokens.
 * @param {Encoder} encoder
 * @param {Float32Array} mel of the whole track
 * @param {number} position of the window, from 0 (start of the track) to 1 (end)
 */
export async function describeWindow(encoder, mel, position) {
	const start = Math.floor(Math.max(0, mel.length / BANDS - WINDOW_FRAMES) * position)
	// what is missing from a track shorter than the window is silence
	const input = new Float32Array(WINDOW_FRAMES * BANDS)
	input.set(mel.subarray(start * BANDS, (start + WINDOW_FRAMES) * BANDS))
	for (let i = 0; i < input.length; i++) input[i] = (input[i] - MEL_MEAN) / MEL_SCALE
	const outputs = await encoder.run({ [encoder.inputNames[0]]: new ort.Tensor("float32", input, [1, WINDOW_FRAMES, BANDS]) })
	const { data, dims } = outputs[encoder.outputNames[0]]
	const values = /** @type {Float32Array} */ (data)
	const [, tokens, size] = dims
	const result = new Float64Array(size * 4)
	for (let i = 0; i < size; i++) {
		let sum = 0
		let squares = 0
		for (let token = 2; token < tokens; token++) {
			const value = values[token * size + i]
			sum += value
			squares += value ** 2
		}
		const mean = sum / (tokens - 2)
		result[i] = values[i]
		result[size + i] = values[size + i]
		result[size * 2 + i] = mean
		result[size * 3 + i] = Math.sqrt(Math.max(0, squares / (tokens - 2) - mean ** 2))
	}
	return result
}

/**
 * @param {Encoder} encoder
 * @param {Float32Array} mel
 */
async function describeMusic(encoder, mel) {
	const start = await describeWindow(encoder, mel, 0)
	const end = await describeWindow(encoder, mel, 1)
	const average = new Float64Array(start.length)
	for (let i = 0; i < SPREAD_WINDOWS; i++) {
		const window = await describeWindow(encoder, mel, (i + 0.5) / SPREAD_WINDOWS)
		for (let j = 0; j < average.length; j++) average[j] += window[j] / SPREAD_WINDOWS
	}
	return [average, start, end]
}

/** @typedef {import("onnxruntime-node").InferenceSession} Encoder */

/**
 * @param {string} folder of the model
 * @param {number} threads
 * @returns {Promise<Encoder>}
 */
export function loadEncoder(folder, threads) {
	return ort.InferenceSession.create(join(folder, "encoder.onnx"), {
		executionProviders: ["cpu"],
		intraOpNumThreads: threads,
		interOpNumThreads: 1,
		// it would keep a lot more memory than is needed, and is not faster here
		enableCpuMemArena: false,
	})
}

/**
 * @param {Encoder} encoder
 * @param {string} path of an audio file
 * @returns {Promise<Float32Array>}
 */
export async function describe(encoder, path) {
	const samples = await decode(path)
	const mel = melSpectrogram(samples)
	const parts = [
		describeLoudness(samples),
		describeSpectrogram(mel),
		...await describeMusic(encoder, mel),
	]
	const description = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0))
	let offset = 0
	for (const part of parts) {
		description.set(part, offset)
		offset += part.length
	}
	return description
}
