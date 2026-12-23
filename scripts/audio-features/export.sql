-- The training set: psql "$DATABASE_URL" --csv -f export.sql > tracks.csv
SELECT
	tracks.id,
	files.path,
	files.duration,
	tracks."artistId" AS artist_id,
	spotify."durationMs" / 1000.0 AS sp_dur,
	spotify.danceability,
	spotify.energy,
	spotify.speechiness,
	spotify.acousticness,
	spotify.instrumentalness,
	spotify.liveness,
	spotify.valence
FROM public."Track" tracks
INNER JOIN public."File" files ON files."trackId" = tracks.id
INNER JOIN public."SpotifyTrack" spotify ON spotify."trackId" = tracks.id
WHERE spotify.danceability > 0 AND spotify."durationMs" IS NOT NULL
ORDER BY tracks.id;
