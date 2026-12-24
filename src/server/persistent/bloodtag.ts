import { execFile } from "node:child_process"
import { dirname, join, relative } from "node:path"
import { promisify } from "node:util"

const modulePath = dirname(new URL(import.meta.url).pathname)
const origin = process.cwd()
const bloodtag = join(relative(origin, modulePath), "bin", "bloodtag", `bloodtag-${process.platform}-${process.arch}`)

/** What the app uses of bloodtag's output, which has the same shape as that of `music-metadata` */
export type AudioMetadata = {
	format: {
		/** "MPEG" (mp3), "FLAC", "M4A/isom/iso2" (mp4), ... */
		container?: string
		codec?: string
		/** in seconds */
		duration?: number
	}
	common: {
		title?: string
		artist?: string
		artists?: string[]
		album?: string
		albumartist?: string
		genre?: string[]
		year?: number
		track: { no: number | null, of: number | null }
		picture?: {
			/** mime type */
			format: string
			data: Buffer
		}[]
	}
	quality: {
		warnings: { message: string }[]
	}
}

const LIMITS = {
	// enough for 45MB of covers, a file made to cause trouble fails instead of filling the server's memory
	maxBuffer: 64 * 1024 * 1024,
	timeout: 30_000,
}

/**
 * @param options.duration read the whole file if it doesn't say how long it is
 * @throws if the file is not an audio file, with the reason as the error's message
 */
export async function parseFile(absolutePath: string, { duration = false } = {}): Promise<AudioMetadata> {
	const args = ["--", absolutePath]
	if (duration) {
		args.unshift("--duration")
	}
	const { stdout } = await promisify(execFile)(join(process.cwd(), bloodtag), args, LIMITS).catch((error) => {
		throw new Error(error.stderr?.trim() || error.message)
	})
	const metadata = JSON.parse(stdout)
	for (const picture of metadata.common.picture ?? []) {
		picture.data = Buffer.from(picture.data, "base64")
	}
	return metadata
}

/** Says how much is missing if the file has less audio than it should, for example because it was cut off while copying */
export function getMissingAudio(metadata: AudioMetadata): string | undefined {
	return metadata.quality.warnings.find(({ message }) => message.startsWith("incomplete"))?.message
}
