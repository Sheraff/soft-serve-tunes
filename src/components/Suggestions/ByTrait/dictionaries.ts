
export const FEATURES = {
	danceability: {
		"0": {
			qualifier: "hectic",
		},
		"1": {
			qualifier: "rhythmic",
		},
	},
	energy: {
		"0": {
			qualifier: "mellow",
		},
		"1": {
			qualifier: "energetic",
		},
	},
	acousticness: {
		"0": {
			qualifier: "electric",
		},
		"1": {
			qualifier: "acoustic",
		},
	},
	instrumentalness: {
		"0": {
			qualifier: "minimal",
		},
		"0.5": {
			qualifier: "musical",
		},
		"1": {
			qualifier: "instrumental",
		},
	},
	liveness: {
		"0": {
			qualifier: "studio",
		},
		"1": {
			qualifier: "live",
		},
	},
	valence: {
		"0": {
			qualifier: "somber",
		},
		"1": {
			qualifier: "upbeat",
		},
	},
	speechiness: {
		"0": {
			qualifier: "melodic",
		},
		"0.4": {
			qualifier: "song",
		},
		"0.8": {
			qualifier: "prose",
		},
	},
} as const
