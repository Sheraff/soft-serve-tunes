// A strict reader for the Prometheus text this app serves: it throws on
// anything a strict scraper would refuse, and returns the samples.
import assert from "node:assert/strict"

const NAME = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/
const SAMPLE = /^([a-z0-9_]+)(?:\{([a-z_]+)="([^"]*)"\})? (\S+)$/

export function parseExposition(text) {
	assert.ok(Buffer.byteLength(text) <= 64 * 1024, "at most 64 KiB")
	assert.ok(text.endsWith("\n"), "ends with a line feed")
	assert.doesNotMatch(text, /[\x00-\x08\x0b-\x1f\x7f]/, "no control characters")
	const families = new Map()
	const samples = []
	let current = null
	for (const line of text.slice(0, -1).split("\n")) {
		if (line.startsWith("# HELP ")) continue
		if (line.startsWith("# TYPE ")) {
			const [, , name, type, ...rest] = line.split(" ")
			assert.equal(rest.length, 0, line)
			assert.match(name, NAME)
			assert.ok(name.length <= 96)
			assert.ok(["gauge", "counter", "histogram"].includes(type), line)
			assert.ok(!families.has(name), `${name} declared once`)
			families.set(name, { type, samples: [] })
			current = name
			continue
		}
		assert.ok(!line.startsWith("#"), `unexpected comment ${line}`)
		const match = SAMPLE.exec(line)
		assert.ok(match, `one sample without timestamp: ${line}`)
		const [, name, label, labelValue, raw] = match
		assert.ok(current, "# TYPE before samples")
		const { type } = families.get(current)
		const suffix = type === "histogram" ? name.slice(current.length) : ""
		assert.equal(name, current + suffix, `${name} belongs to ${current}`)
		if (type === "histogram") assert.ok(["_bucket", "_sum", "_count"].includes(suffix), name)
		if (suffix === "_bucket") {
			assert.equal(label, "le", name)
			assert.match(labelValue, /^(\+Inf|[0-9]+(\.[0-9]+)?)$/)
		} else if (label !== undefined) {
			assert.notEqual(label, "le")
			assert.match(labelValue, /^[a-z0-9][a-z0-9_.-]{0,31}$/)
		}
		const value = Number(raw)
		assert.ok(Number.isFinite(value) && raw !== "-0", `finite value ${line}`)
		const sample = { family: current, name, labels: label ? { [label]: labelValue } : {}, value }
		assert.ok(!samples.some((s) => s.name === name && JSON.stringify(s.labels) === JSON.stringify(sample.labels)), `unique ${line}`)
		families.get(current).samples.push(sample)
		samples.push(sample)
	}
	assert.ok(families.size <= 64, "at most 64 families")
	assert.ok(samples.length <= 128, "at most 128 samples")
	for (const [name, { type, samples: own }] of families) {
		if (type !== "histogram") continue
		const buckets = own.filter((s) => s.name.endsWith("_bucket"))
		const bounds = buckets.map((s) => (s.labels.le === "+Inf" ? Infinity : Number(s.labels.le)))
		assert.equal(bounds.at(-1), Infinity, `${name} ends with +Inf`)
		bounds.forEach((bound, i) => i > 0 && assert.ok(bound > bounds[i - 1], `${name} bounds increase`))
		buckets.forEach((s, i) => i > 0 && assert.ok(s.value >= buckets[i - 1].value, `${name} buckets are cumulative`))
		const count = own.find((s) => s.name === `${name}_count`)
		assert.ok(own.some((s) => s.name === `${name}_sum`), `${name}_sum`)
		assert.equal(buckets.at(-1).value, count.value, `${name} +Inf equals count`)
	}
	return samples
}

/** The value of one sample, by name and optional label. */
export function valueOf(samples, name, labels = {}) {
	const found = samples.find((s) => s.name === name && JSON.stringify(s.labels) === JSON.stringify(labels))
	assert.ok(found, `${name} ${JSON.stringify(labels)} present`)
	return found.value
}
