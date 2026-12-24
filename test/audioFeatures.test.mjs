// @ts-check
import assert from "node:assert/strict"
import { execFileSync, fork } from "node:child_process"
import { once } from "node:events"
import { existsSync } from "node:fs"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { UnreadableFile, checkDecoder, decode } from "../src/server/persistent/audioFeatures/describe.mjs"
import { loadHead } from "../src/server/persistent/audioFeatures/head.mjs"
import { BANDS, SAMPLE_RATE, melSpectrogram } from "../src/server/persistent/audioFeatures/spectrogram.mjs"

/*
 * Run with `npm test`. Needs ffmpeg. The last test also needs the model, and is skipped without it.
 */

const WORKER = new URL("../src/server/persistent/audioFeatures/worker.mjs", import.meta.url)
const MODEL_FOLDER = process.env.AUDIO_FEATURES_MODEL_FOLDER || "model/audio-features"

/** @type {string} */
let folder
/** @type {string} */
let music
/** @type {string} */
let text

before(async () => {
	folder = await mkdtemp(join(tmpdir(), "audio-features-"))
	music = join(folder, "music.flac")
	text = join(folder, "text.mp3")
	// a chord that pulses twice per second
	execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "aevalsrc='(sin(2*PI*220*t)+sin(2*PI*277*t)+sin(2*PI*330*t))/4*exp(-6*mod(t,0.5))':s=16000:d=40", music])
	await writeFile(text, "this is not music")
})

after(() => rm(folder, { recursive: true, force: true }))

/**
 * @param {unknown} sizes
 * @param {number[]} numbers
 */
async function writeHead(sizes, numbers) {
	await writeFile(join(folder, "head.json"), JSON.stringify(sizes))
	await writeFile(join(folder, "head.bin"), new Uint8Array(Float32Array.from(numbers).buffer))
}

/**
 * @param {number} actual
 * @param {number} expected
 */
function near(actual, expected) {
	assert.ok(Math.abs(actual - expected) < 1e-3, `${actual} instead of ${expected}`)
}

/**
 * With only `folder` on the PATH, and maybe a program that takes the place of ffmpeg
 * @param {() => Promise<unknown>} callback
 */
async function withoutFfmpeg(callback) {
	const { PATH } = process.env
	process.env.PATH = folder
	try {
		await callback()
	} finally {
		process.env.PATH = PATH
	}
}

test("the spectrogram stays the one that the model was trained with", () => {
	// Values for this tone from when the code gave the same as Essentia (within 0.0006) on real tracks.
	// If they have to change, the model has to be trained again.
	const EXPECTED = { frames: 61, loudestBand: 31, around: [0.17356, 5.44639, 6.05739, 5.667, 4.54259] }
	// 1s at 1 kHz
	const tone = Float32Array.from({ length: SAMPLE_RATE }, (_, i) => 0.5 * Math.sin(2 * Math.PI * 1000 * i / SAMPLE_RATE))
	const mel = melSpectrogram(tone)
	const middle = Math.floor(mel.length / BANDS / 2)
	const frame = Array.from(mel.subarray(middle * BANDS, (middle + 1) * BANDS))
	assert.equal(mel.length / BANDS, EXPECTED.frames)
	assert.equal(frame.indexOf(Math.max(...frame)), EXPECTED.loudestBand)
	EXPECTED.around.forEach((value, i) => {
		const band = EXPECTED.loudestBand - 2 + i
		assert.ok(Math.abs(frame[band] - value) < 1e-3, `band ${band}: ${frame[band]} instead of ${value}`)
	})
	assert.ok(melSpectrogram(new Float32Array(SAMPLE_RATE)).every(value => value === 0), "silence is 0")
})

test("the head mixes the features of known tracks", async () => {
	// like older models, this one has the same number of examples for all parts
	const numbers = [
		// first part
		1, 0, // offset
		1, 0, 0, 1, // projection
		0, 0, 3, 0, // 2 known tracks
		0.5, -0.5, // their weights
		0.5, // average
		// second part, which only looks at the first input
		0, 0,
		1, 0,
		0, 0, 3, 0,
		0, 0,
		2,
	]
	const sizes = {
		inputs: 2, dimensions: 2, examples: 2,
		parts: [{ features: ["energy"], logit: [false], inputs: 2, gamma: 1 }, { features: ["liveness"], logit: [true], inputs: 1, gamma: 1 }],
	}
	await writeHead(sizes, numbers)
	const head = await loadHead(folder)
	// a track at a distance of 3 is still a bit similar: 4 * exp(-3) = 0.199
	near(head(Float32Array.of(1, 0)).features.energy, 1 - 0.0996)
	near(head(Float32Array.of(4, 0)).features.energy, 0.0996)
	near(head(Float32Array.of(2.5, 0)).features.energy, 0.5)
	near(head(Float32Array.of(2.5, 0)).features.liveness, 0.8808)
	assert.deepEqual(head(Float32Array.of(3, -4)).vector, [64, -127])
	assert.throws(() => head(Float32Array.of(0)), /expects 2 numbers/)
	assert.throws(() => head(Float32Array.of(NaN, 0)), /invalid numbers/)
	assert.throws(() => head(Float32Array.of(0, Infinity)), /invalid numbers/)

	await writeHead({ ...sizes, examples: 1 }, numbers)
	await assert.rejects(loadHead(folder), /head.json needs/)
})

test("each part of the head can have its own number of known tracks", async t => {
	const numbers = [
		// first part
		0, 0, // offset
		1, 0, 0, 1, // projection
		0, 0, 20, 0, 40, 0, // 3 known tracks, too far apart to be mixed
		0.1, -0.1, 0.2, -0.2, 0.3, -0.3, // their weights for each feature
		0.5, 0.5, // averages
		// second part
		0, 0,
		1, 0, 0, 1,
		0, 20, // 1 known track
		0.25,
		0.5,
	]
	const energy = { features: ["energy", "valence"], logit: [false, false], inputs: 2, gamma: 1, examples: 3 }
	const liveness = { features: ["liveness"], logit: [false], inputs: 2, gamma: 1, examples: 1 }
	const sizes = { inputs: 2, dimensions: 2, parts: [energy, liveness] }

	const { examples: _, ...withoutExamples } = liveness
	for (const [name, variant] of Object.entries({
		"own numbers": sizes,
		"own numbers win over the shared one": { ...sizes, examples: 2 },
		"shared number for the part without its own": { ...sizes, examples: 1, parts: [energy, withoutExamples] },
	})) {
		await t.test(name, async () => {
			await writeHead(variant, numbers)
			const head = await loadHead(folder)
			for (const { input, ...expected } of [
				{ input: [0, 0], energy: 0.6, valence: 0.4, liveness: 0.5 },
				{ input: [20, 0], energy: 0.7, valence: 0.3, liveness: 0.5 },
				{ input: [40, 0], energy: 0.8, valence: 0.2, liveness: 0.5 },
				{ input: [0, 20], energy: 0.5, valence: 0.5, liveness: 0.75 },
			]) {
				const { features } = head(Float32Array.from(input))
				near(features.energy, expected.energy)
				near(features.valence, expected.valence)
				near(features.liveness, expected.liveness)
			}
		})
	}

	// numbers that are missing, or that no part asked for
	await writeHead(sizes, numbers.slice(0, -1))
	await assert.rejects(loadHead(folder), /head.bin has 29 numbers, but head.json needs 30/)
	await writeHead(sizes, [...numbers, 0])
	await assert.rejects(loadHead(folder), /head.bin has 31 numbers, but head.json needs 30/)
	// a file cut in the middle of a number
	await writeHead(sizes, numbers)
	await writeFile(join(folder, "head.bin"), (await readFile(join(folder, "head.bin"))).subarray(0, -1))
	await assert.rejects(loadHead(folder), RangeError)
	// a wrong number of examples in only one of the parts
	await writeHead({ ...sizes, parts: [energy, { ...liveness, examples: 2 }] }, numbers)
	await assert.rejects(loadHead(folder), /head.json needs 33/)
	await writeHead({ ...sizes, parts: [{ ...energy, examples: 2 }, liveness] }, numbers)
	await assert.rejects(loadHead(folder), /head.json needs 26/)
	await writeHead({ ...sizes, parts: [energy, withoutExamples] }, numbers)
	await assert.rejects(loadHead(folder), /invalid number of examples for liveness: undefined/)
	await writeHead({ ...sizes, parts: [energy, { ...liveness, examples: 1.5 }] }, numbers)
	await assert.rejects(loadHead(folder), /invalid number of examples for liveness: 1.5/)
})

test("only the file is blamed for what comes from the file", async () => {
	assert.equal((await decode(music)).length, 40 * SAMPLE_RATE)
	await assert.rejects(decode(text), UnreadableFile)
	// ffmpeg has other exit codes for these
	for (const name of ["empty.ogg", "cut.flac"]) {
		const path = join(folder, name)
		await writeFile(path, name === "cut.flac" ? "fLaC\0\0\0\x22" : "")
		await assert.rejects(decode(path), UnreadableFile, name)
	}
	const isNotTheFile = (/** @type {unknown} */ e) => e instanceof Error && !(e instanceof UnreadableFile)
	await assert.rejects(decode(join(folder, "missing.mp3")), isNotTheFile)
	await withoutFfmpeg(async () => {
		await assert.rejects(decode(music), isNotTheFile)
		await assert.rejects(decode(text), isNotTheFile)
		await assert.rejects(checkDecoder())
		// like when there is no memory left
		await writeFile(join(folder, "ffmpeg"), "#!/bin/sh\necho Cannot allocate memory >&2\nexit 244\n")
		await chmod(join(folder, "ffmpeg"), 0o755)
		await assert.rejects(decode(music), isNotTheFile)
		// or when it fails after some of the audio
		await writeFile(join(folder, "ffmpeg"), "#!/bin/sh\n/usr/bin/head -c 320000 /dev/zero\nexit 244\n")
		await assert.rejects(decode(music), isNotTheFile)
		await rm(join(folder, "ffmpeg"))
	})
})

const needsModel = { skip: !existsSync(join(MODEL_FOLDER, "head.bin")) && `no model in ${MODEL_FOLDER}` }

test("the worker measures music, and reports files without any", needsModel, async () => {
	const { parts, dimensions } = JSON.parse(await readFile(join(MODEL_FOLDER, "head.json"), "utf8"))
	const worker = fork(WORKER, [MODEL_FOLDER])
	try {
		worker.send({ path: music })
		const [measured] = await once(worker, "message")
		assert.deepEqual(Object.keys(measured.features).sort(), parts.flatMap((/** @type {{ features: string[] }} */ part) => part.features).sort())
		assert.equal(measured.vector.length, dimensions)
		assert.equal(Math.max(...measured.vector.map(Math.abs)), 127)
		for (const value of Object.values(measured.features)) assert.ok(value >= 0 && value <= 1, `${value} is not between 0 and 1`)
		assert.ok(measured.features.instrumentalness > 0.5, "nobody sings in this file")
		// above 0.33, Spotify takes it for speech mixed with music
		assert.ok(measured.features.speechiness < 0.33, "nobody speaks in this file")
		worker.send({ path: text })
		const [failed] = await once(worker, "message")
		assert.match(failed.unreadable, /only 0.0s of audio/)
	} finally {
		worker.kill()
	}
	await withoutFfmpeg(async () => {
		const [code] = await once(fork(WORKER, [MODEL_FOLDER], { stdio: "ignore" }), "exit")
		assert.notEqual(code, 0, "the worker does not start without ffmpeg")
	})
})
