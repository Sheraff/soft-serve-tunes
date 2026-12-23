"""Makes head.json and head.bin, the part of the model that turns the
descriptions of tracks into features, from the tracks that Spotify measured.

    pip install numpy
    python train.py tracks.csv descriptions evaluate
    python train.py tracks.csv descriptions model/audio-features

`evaluate` only tells how good it is, on artists that it did not learn from.
See head.mjs for what the result does.
"""
import csv
import json
import sys
from pathlib import Path

import numpy as np

FEATURES = ["danceability", "energy", "speechiness", "acousticness", "instrumentalness", "liveness", "valence"]
# parts of what describe.mjs gives, with how much each one matters: loudness and onsets,
# spectrogram, layers of the music encoder, start and end of the track
GROUPS = [(14, 0.5), (192, 1.0), (4 * 4 * 768, 3.0), (2 * 1280, 1.0)]
DIMENSIONS = 256
# 0.1 and 1.0 were also tried: 0.3 was the best on every part of the evaluation
GAMMAS = (0.3,)
ALPHAS = (0.01, 0.03, 0.1, 0.3, 1.0)
CLIP = 8
CURVE_POINTS = 101
# how much of the spread of Spotify's values to give back to our predictions
STRETCH = 1.0


def load(tracks, descriptions):
    x, y, artists, ids = [], [], [], []
    for row in csv.DictReader(open(tracks, encoding="utf8")):
        file = Path(descriptions, f"{row['id']}.f32")
        # another length means that Spotify was asked about another recording
        if not row["danceability"] or float(row["danceability"]) <= 0 or abs(float(row["duration"]) - float(row["sp_dur"])) > 15 or not file.exists():
            continue
        x.append(np.fromfile(file, np.float32))
        y.append([float(row[feature]) for feature in FEATURES])
        artists.append(row["artist_id"])
        ids.append(row["id"])
    return np.stack(x), np.array(y), np.array(artists), ids


def split_by_artist(artists, count, seed=0):
    """Groups of tracks of similar sizes, with each artist in only one of them."""
    names, sizes = np.unique(artists, return_counts=True)
    order = np.random.default_rng(seed).permutation(len(names))
    totals, group = np.zeros(count), {}
    for i in sorted(order, key=lambda i: -sizes[i]):
        smallest = int(np.argmin(totals))
        group[names[i]] = smallest
        totals[smallest] += sizes[i]
    return np.array([group[artist] for artist in artists])


class Projection:
    def __init__(self, x):
        self.mean = x.mean(0)
        importance = np.concatenate([np.full(size, np.sqrt(weight / size)) for size, weight in GROUPS])
        self.scale = importance / (x.std(0) + 1e-6)
        self.limit = CLIP * importance
        scaled = self.rescale(x)
        # principal components, through the smallest of the two possible matrices
        small = len(x) < x.shape[1]
        values, vectors = np.linalg.eigh(scaled @ scaled.T if small else scaled.T @ scaled)
        top = np.argsort(-values)[:DIMENSIONS]
        self.vectors = scaled.T @ vectors[:, top] / np.sqrt(values[top]) if small else vectors[:, top]

    def rescale(self, x):
        return np.clip((x - self.mean) * self.scale, -self.limit, self.limit)

    def __call__(self, x):
        return self.rescale(x) @ self.vectors


def distances(a, b):
    return np.maximum((a**2).sum(1)[:, None] + (b**2).sum(1)[None] - 2 * a @ b.T, 0)


def fit_predict(known, y, others, settings):
    """Predictions for `others` with each (gamma, alpha), and the weights that gave them."""
    near, far = distances(known, known), distances(others, known)
    typical, mean, result = np.median(near), y.mean(0), {}
    for gamma in sorted({gamma for gamma, _ in settings}):
        values, vectors = np.linalg.eigh(np.exp(-gamma / typical * near))
        rotated, similar = vectors.T @ (y - mean), np.exp(-gamma / typical * far)
        for alpha in [a for g, a in settings if g == gamma]:
            weights = vectors @ (rotated / (values[:, None] + alpha))
            result[gamma, alpha] = similar @ weights + mean, weights, gamma / typical, mean
    return result


def choose(x, y, artists):
    """Best gamma, best alpha for each feature, and honest predictions for all these tracks."""
    settings = [(gamma, alpha) for gamma in GAMMAS for alpha in ALPHAS]
    group = split_by_artist(artists, 5, seed=1)
    predictions = {setting: np.zeros_like(y) for setting in settings}
    for i in range(5):
        train, test = group != i, group == i
        project = Projection(x[train])
        for setting, (prediction, *_) in fit_predict(project(x[train]), y[train], project(x[test]), settings).items():
            predictions[setting][test] = prediction
    errors = {setting: ((p - y) ** 2).mean(0) / y.var(0) for setting, p in predictions.items()}
    gamma = min(GAMMAS, key=lambda g: np.min([errors[g, a] for a in ALPHAS], axis=0).sum())
    alphas = [min(ALPHAS, key=lambda a: errors[gamma, a][k]) for k in range(len(FEATURES))]
    return gamma, alphas, np.stack([predictions[gamma, a][:, k] for k, a in enumerate(alphas)], 1)


def make_curve(predicted, actual, stretch):
    """Gives predictions the distribution that the actual values have."""
    ratios = np.linspace(0, 1, CURVE_POINTS)
    source = np.maximum.accumulate(np.quantile(predicted, ratios) + np.arange(CURVE_POINTS) * 1e-7)
    target = stretch * np.quantile(actual, ratios) + (1 - stretch) * np.clip(source, 0, 1)
    return source, np.maximum.accumulate(target)


def train(x, y, artists, stretch=STRETCH):
    gamma, alphas, honest = choose(x, y, artists)
    project = Projection(x)
    known = project(x)
    fitted = fit_predict(known, y, known[:1], [(gamma, alpha) for alpha in set(alphas)])
    return {
        "project": project, "known": known, "gamma": fitted[gamma, alphas[0]][2], "mean": y.mean(0), "settings": (gamma, alphas),
        "weights": np.stack([fitted[gamma, alpha][1][:, k] for k, alpha in enumerate(alphas)], 1),
        "curves": [make_curve(honest[:, k], y[:, k], stretch) for k in range(len(FEATURES))],
    }


def predict(model, x, curved=True):
    raw = np.exp(-model["gamma"] * distances(model["project"](x), model["known"])) @ model["weights"] + model["mean"]
    return np.stack([np.interp(raw[:, k], *model["curves"][k]) for k in range(len(FEATURES))], 1) if curved else np.clip(raw, 0, 1)


def ranks(values):
    return np.argsort(np.argsort(values, axis=0, kind="stable"), axis=0, kind="stable")


def report(y, p, title):
    r2 = 1 - ((y - p) ** 2).sum(0) / ((y - y.mean(0)) ** 2).sum(0)
    print(title)
    for k, feature in enumerate(FEATURES):
        rank = np.corrcoef(ranks(y[:, k]), ranks(p[:, k]))[0, 1]
        print(f"  {feature:17} R2 {r2[k]:5.2f}   rank correlation {rank:4.2f}   average error {abs(y[:, k] - p[:, k]).mean():.3f}")


def save(model, folder):
    project, folder = model["project"], Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    numbers = [project.mean, project.scale, project.limit, project.vectors, model["known"], model["weights"], model["mean"]]
    numbers += [part for curve in model["curves"] for part in curve]
    np.concatenate([np.ravel(part) for part in numbers]).astype("<f4").tofile(folder / "head.bin")
    (folder / "head.json").write_text(json.dumps({
        "features": FEATURES, "inputs": len(project.mean), "dimensions": project.vectors.shape[1],
        "examples": len(model["known"]), "gamma": float(model["gamma"]), "curvePoints": CURVE_POINTS,
    }, indent="\t") + "\n")


if __name__ == "__main__":
    tracks, descriptions, target = sys.argv[1:4]
    x, y, artists, ids = load(tracks, descriptions)
    print(f"{len(x)} tracks by {len(set(artists))} artists")
    if target == "evaluate":
        group, raw, curved = split_by_artist(artists, 5), np.zeros_like(y), np.zeros_like(y)
        only = [int(fold) for fold in sys.argv[4:5]] or range(5)
        for i in only:
            test = group == i
            model = train(x[~test], y[~test], artists[~test])
            raw[test], curved[test] = predict(model, x[test], False), predict(model, x[test])
            print("part", i, "settings", model["settings"], flush=True)
        done = np.isin(group, list(only))
        if len(sys.argv) > 5:
            np.savez(sys.argv[5], ids=np.array(ids)[done], y=y[done], raw=raw[done], curved=curved[done])
        report(y[done], raw[done], "before the curve")
        report(y[done], curved[done], "after the curve")
    else:
        model = train(x, y, artists)
        save(model, target)
        print("settings", model["settings"])
