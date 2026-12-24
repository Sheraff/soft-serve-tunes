import { router, publicProcedure, protectedProcedure } from "server/trpc/trpc"
import { z } from "zod"
import { lastFm } from "server/persistent/lastfm"
import { spotify } from "server/persistent/spotify"
import { audioDb } from "server/persistent/audiodb"
import log from "utils/logger"
import retryable from "utils/retryable"
import { socketServer } from "utils/typedWs/server"
import { prisma } from "server/db/client"
import { TRPCError } from "@trpc/server"
import { TRACK_TRAITS, type TraitTarget, traitsSql } from "server/db/trackTraits"
import { pickVariedTracks } from "server/db/variedTracks"

export const zTrackTraits = z.enum(TRACK_TRAITS)

const searchable = publicProcedure.query(({ ctx }) => {
  return ctx.prisma.track.findMany({
    select: {
      id: true,
      name: true,
      artist: {
        select: {
          name: true,
        },
      },
      album: {
        select: {
          name: true,
        },
      },
    }
  })
})

const miniature = publicProcedure.input(z.object({
  id: z.string(),
})).query(async ({ input, ctx }) => {
  const track = await ctx.prisma.track.findUnique({
    where: { id: input.id },
    select: {
      id: true,
      name: true,
      createdAt: true,
      position: true,
      userData: { select: { favorite: true } },
      album: { select: { id: true, name: true } },
      artist: { select: { id: true, name: true } },
      cover: { select: { id: true, palette: true, blur: true } },
      spotify: { select: { explicit: true } },
      file: { select: { container: true } },
      feats: { select: { id: true, name: true } },
    }
  })
  if (!track) {
    throw new TRPCError({ code: "NOT_FOUND", message: `track.miniature looked for unknown track by id ${input.id}` })
  }

  lastFm.findTrack(input.id)
  spotify.findTrack(input.id)
  audioDb.fetchTrack(input.id)

  return track
})

const playcount = protectedProcedure.input(z.object({
  id: z.string(),
})).mutation(async ({ input, ctx }) => {
  const now = new Date().toISOString()
  const track = await retryable(() => ctx.prisma.track.findUnique({
    where: { id: input.id },
    select: { albumId: true, artistId: true, name: true },
  }))
  if (!track) {
    throw new TRPCError({ code: "NOT_FOUND", message: `could not find track ${input.id} for playcount increase` })
  }

  await ctx.prisma.$transaction([
    ctx.prisma.track.update({
      where: { id: input.id },
      data: {
        userData: {
          upsert: {
            update: { playcount: { increment: 1 }, lastListen: now },
            create: { playcount: 1, lastListen: now }
          }
        }
      }
    }),
    ...(track.albumId ? [
      ctx.prisma.album.update({
        where: { id: track.albumId },
        data: {
          userData: {
            upsert: {
              update: { playcount: { increment: 1 }, lastListen: now },
              create: { playcount: 1, lastListen: now }
            }
          }
        }
      })
    ] : []),
    ...(track.artistId ? [
      ctx.prisma.artist.update({
        where: { id: track.artistId },
        data: {
          userData: {
            upsert: {
              update: { playcount: { increment: 1 }, lastListen: now },
              create: { playcount: 1, lastListen: now }
            }
          }
        }
      })
    ] : []),
  ])

  log("info", "200", "trpc", `playcount +1 track "${track.name}"`)
  socketServer.emit("invalidate", { type: "track", id: input.id })
  if (track.albumId)
    socketServer.emit("invalidate", { type: "album", id: track.albumId })
  if (track.artistId)
    socketServer.emit("invalidate", { type: "artist", id: track.artistId })
  if (track.albumId || track.artistId)
    socketServer.emit("metrics", { type: "listen-count" })
})

const like = protectedProcedure.input(z.object({
  id: z.string(),
  toggle: z.boolean(),
})).mutation(async ({ input, ctx }) => {
  const track = await retryable(() => ctx.prisma.track.findUnique({
    where: { id: input.id },
    select: { albumId: true, artistId: true, name: true },
  }))

  const kind = input.toggle ? "increment" : "decrement"
  const init = input.toggle ? 1 : 0

  if (!track) {
    throw new TRPCError({ code: "NOT_FOUND", message: `could not find track ${input.id} for like ${kind}` })
  }

  const { albumId, artistId } = track
  await ctx.prisma.$transaction([
    ctx.prisma.track.update({
      where: { id: input.id },
      data: {
        userData: {
          upsert: {
            update: { favorite: input.toggle },
            create: { favorite: input.toggle }
          }
        }
      }
    }),
    ...(albumId ? [
      ctx.prisma.album.update({
        where: { id: albumId },
        data: {
          userData: {
            upsert: {
              update: { favorite: { [kind]: 1 } },
              create: { favorite: init }
            }
          }
        }
      })
    ] : []),
    ...(artistId ? [
      ctx.prisma.artist.update({
        where: { id: artistId },
        data: {
          userData: {
            upsert: {
              update: { favorite: { [kind]: 1 } },
              create: { favorite: init }
            }
          }
        }
      })
    ] : []),
  ])

  log("info", "200", "trpc", `like ${input.toggle} track "${track.name}"`)
  socketServer.emit("invalidate", { type: "track", id: input.id })
  if (albumId)
    socketServer.emit("invalidate", { type: "album", id: albumId })
  if (artistId)
    socketServer.emit("invalidate", { type: "artist", id: artistId })
  socketServer.emit("metrics", { type: "likes" })

  return track
})

/** See `pickVariedTracks`, for each trait */
const COST_PER_REPEAT = 0.02

export async function getTracksByMultiTraitsWithTarget(
  traits: TraitTarget[],
  count: number,
) {
  const { distance, isTrackClose } = traitsSql(traits)
  const tracks = await prisma.$queryRaw<{
    id: string
    name: string
    simplified: string
    distance: number
    artistId: string | null
    artistName: string | null
    albumId: string | null
    albumName: string | null
  }[]>`
    SELECT
      tracks.id as id,
      tracks.name as name,
      tracks.simplified as simplified,
      ${distance} as distance,
      artists.id as "artistId",
      artists.name as "artistName",
      albums.id as "albumId",
      albums.name as "albumName"
    FROM public."TrackFeatures" features
    INNER JOIN public."Track" tracks ON tracks.id = features."trackId"
    INNER JOIN public."File" files ON files."trackId" = tracks.id
    LEFT JOIN public."Artist" artists ON artists.id = tracks."artistId"
    LEFT JOIN public."Album" albums ON albums.id = tracks."albumId"
    WHERE ${isTrackClose}
    -- several tracks can be exactly on the target: without the hash, always the oldest would be chosen
    ORDER BY ${distance} ASC, md5(tracks.id)
    -- a lot more than needed, because many can be by the same artists
    LIMIT ${count * 40}
    ;
  `

  const ranked = tracks.map(({ id, name, simplified, distance, artistId, artistName, albumId, albumName }) => ({
    distance,
    track: {
      id,
      name,
      simplified,
      artist: artistId ? { id: artistId, name: artistName! } : null,
      album: albumId ? { id: albumId, name: albumName! } : null,
    },
  }))
  return pickVariedTracks(ranked, count, COST_PER_REPEAT * traits.length)
    .map(({ id, name, artist, album }) => ({ id, name, artist, album }))
}

const byMultiTraits = protectedProcedure.input(z.object({
  traits: z.array(z.object({
    trait: zTrackTraits,
    value: z.string(),
  })),
})).query(async ({ input }) => {
  return getTracksByMultiTraitsWithTarget(input.traits, 6)
})

export const trackRouter = router({
  searchable,
  miniature,
  playcount,
  like,
  byMultiTraits,
})
