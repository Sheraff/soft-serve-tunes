// @ts-check
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, loadEncoders } from "../../src/server/persistent/audioFeatures/describe.mjs"

/*
 * Describes the tracks of the training set, with the code that the app uses:
 *
 *     node scripts/audio-features/describe.mjs tracks.csv /path/to/music model/audio-features descriptions [part] [parts]
 *
 * Takes 1 to 3 seconds per track. To go faster, start several of them, each
 * with its own part: `... descriptions 0 4`, `... descriptions 1 4`, etc.
 * Tracks that are already described are skipped.
 */

const [tracks, music, model, output, part = "0", parts = "1"] = process.argv.slice(2)
if (!tracks || !music || !model || !output) throw new Error("usage: describe.mjs tracks.csv music model output [part] [parts]")

// id and path are the first two columns, and only the path can have quotes
const lines = readFileSync(tracks, "utf8").trim().split("\n").slice(1).map(line => {
	const [, id, quoted, plain] = line.match(/^([^,]+),(?:"((?:[^"]|"")*)"|([^,]*)),/) ?? []
	if (!id) throw new Error(`cannot read line: ${line}`)
	return { id, path: quoted?.replaceAll("\"\"", "\"") ?? plain ?? "" }
})
mkdirSync(output, { recursive: true })
const encoders = await loadEncoders(model, 1)
for (let i = Number(part); i < lines.length; i += Number(parts)) {
	const { id, path } = /** @type {{ id: string, path: string }} */ (lines[i])
	const file = join(output, `${id}.f32`)
	if (existsSync(file)) continue
	try {
		writeFileSync(`${file}.tmp`, await describe(encoders, join(music, path)))
		renameSync(`${file}.tmp`, file)
	} catch (e) {
		console.error(`skipped ${path}: ${e instanceof Error ? e.message : e}`)
	}
}
