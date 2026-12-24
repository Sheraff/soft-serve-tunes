// @ts-check

/*
 * The mel spectrogram that Essentia's models were trained on, a port of its
 * `TensorflowInputMusiCNN`. The models only give good results when their input
 * is computed exactly like this: do not "fix" the unusual parts (symmetric
 * window, log10(1 + 10000x)).
 */

export const SAMPLE_RATE = 16000
export const BANDS = 96
export const HOP = 256
const FRAME = 512
const BINS = FRAME / 2 + 1

const MEL_BREAK = 1000
const MEL_LINEAR = 200 / 3
const MEL_LOG = Math.log(6.4) / 27
const hzToMel = (/** @type {number} */ hz) => hz < MEL_BREAK
	? hz / MEL_LINEAR
	: MEL_BREAK / MEL_LINEAR + Math.log(hz / MEL_BREAK) / MEL_LOG
const melToHz = (/** @type {number} */ mel) => mel < MEL_BREAK / MEL_LINEAR
	? mel * MEL_LINEAR
	: MEL_BREAK * Math.exp((mel - MEL_BREAK / MEL_LINEAR) * MEL_LOG)

/** Triangular filters of equal area, as the first bin of each one and its weights from there */
const filters = Array.from({ length: BANDS }, (_, band) => {
	const [low, center, high] = /** @type {[number, number, number]} */ ([0, 1, 2].map(i => melToHz(hzToMel(SAMPLE_RATE / 2) * (band + i) / (BANDS + 1))))
	const weights = Array.from({ length: BINS }, (_, bin) => {
		const hz = bin * SAMPLE_RATE / FRAME
		return Math.max(0, Math.min((hz - low) / (center - low), (high - hz) / (high - center))) * 2 / (high - low)
	})
	const start = weights.findIndex(weight => weight > 0)
	return start < 0
		? { start: 0, weights: new Float64Array(0) }
		: { start, weights: Float64Array.from(weights.slice(start, weights.findLastIndex(weight => weight > 0) + 1)) }
})

const hann = Float64Array.from({ length: FRAME }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (FRAME - 1)))
const cos = Float64Array.from({ length: FRAME / 2 }, (_, i) => Math.cos(2 * Math.PI * i / FRAME))
const sin = Float64Array.from({ length: FRAME / 2 }, (_, i) => -Math.sin(2 * Math.PI * i / FRAME))
const FFT_BITS = Math.log2(FRAME)
const reversed = Uint16Array.from({ length: FRAME }, (_, i) => {
	let result = 0
	for (let bit = 0; bit < FFT_BITS; bit++) if (i & (1 << bit)) result |= 1 << (FFT_BITS - 1 - bit)
	return result
})

/**
 * @param {Float32Array} samples mono, at SAMPLE_RATE
 * @returns {Float32Array} BANDS values per frame, one frame every HOP samples
 */
export function melSpectrogram(samples) {
	const frames = Math.max(0, Math.floor((samples.length - FRAME) / HOP) + 1)
	const mel = new Float32Array(frames * BANDS)
	const re = new Float64Array(FRAME)
	const im = new Float64Array(FRAME)
	const power = new Float64Array(BINS)
	for (let frame = 0; frame < frames; frame++) {
		for (let i = 0; i < FRAME; i++) {
			re[reversed[i]] = samples[frame * HOP + i] * hann[i]
		}
		im.fill(0)
		for (let size = 2; size <= FRAME; size *= 2) {
			const half = size / 2
			const step = FRAME / size
			for (let start = 0; start < FRAME; start += size) {
				for (let j = 0; j < half; j++) {
					const a = start + j
					const b = a + half
					const c = cos[j * step]
					const s = sin[j * step]
					const x = re[b] * c - im[b] * s
					const y = re[b] * s + im[b] * c
					re[b] = re[a] - x
					im[b] = im[a] - y
					re[a] += x
					im[a] += y
				}
			}
		}
		for (let bin = 0; bin < BINS; bin++) {
			power[bin] = re[bin] ** 2 + im[bin] ** 2
		}
		for (let band = 0; band < BANDS; band++) {
			const { start, weights } = filters[band]
			let sum = 0
			for (let i = 0; i < weights.length; i++) sum += weights[i] * power[start + i]
			mel[frame * BANDS + band] = Math.log10(1 + 10000 * sum)
		}
	}
	return mel
}
