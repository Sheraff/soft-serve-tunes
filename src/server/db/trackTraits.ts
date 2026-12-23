import { Prisma } from "@prisma/client"

/** The measurements of `TrackFeatures` that tracks and albums can be picked by, each between 0 and 1 */
export const TRACK_TRAITS = [
	"danceability",
	"energy",
	"speechiness",
	"acousticness",
	"instrumentalness",
	"liveness",
	"valence",
] as const

export type TrackTrait = typeof TRACK_TRAITS[number]
export type TrackFeatureValues = Record<TrackTrait, number>
export type TraitTarget = { trait: TrackTrait, value: number | string }

/** Shorter tracks (intros, skits) are not worth suggesting */
const MIN_DURATION_SECONDS = 30

/**
 * SQL pieces to rank tracks by how close they are to a target on every trait.
 * For a query in which `features` is "TrackFeatures" and `files` is "File".
 */
export function traitsSql(traits: TraitTarget[]) {
	if (traits.length === 0) {
		throw new Error("at least one trait is needed to rank tracks")
	}
	const distances = traits.map(({ trait, value }) => {
		// a column name cannot be a query parameter, so it can only be one of the names above
		if (!TRACK_TRAITS.includes(trait)) throw new Error(`unknown trait ${trait}`)
		const target = Number(value)
		if (!Number.isFinite(target)) throw new Error(`invalid target for trait ${trait}`)
		// sent as text, because Prisma sends whole numbers as integers, which Postgres refuses to read as floats
		return Prisma.sql`ABS(${String(target)}::text::float8 - features.${Prisma.raw(`"${trait}"`)})`
	})
	return {
		distance: Prisma.sql`(${Prisma.join(distances, " + ")})`,
		// a missing value makes its distance NULL, which is not < 0.5 either
		isCandidate: Prisma.sql`(files."duration" > ${Prisma.raw(String(MIN_DURATION_SECONDS))} AND ${Prisma.join(distances.map(distance => Prisma.sql`${distance} < 0.5`), " AND ")})`,
	}
}
