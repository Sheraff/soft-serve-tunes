`bloodtag-linux-x64`, `bloodtag-linux-arm64` and `bloodtag-darwin-arm64` read tags, covers and durations of audio files, and print them as JSON. They replace the `music-metadata` package: the output has the same shape, except that covers are in base64.

- source: https://github.com/Sheraff/bloodtag, version 0.1.0, built by its CI from commit `b96310a3b85fbf8725618c8977c6ceb76f20ace3`
- license: [MIT](LICENSE)
- on linux they need glibc 2.34 (Debian 12), and AVX2 on x64. On macos they need version 15

```
56f33e4a770949aba023bf83e6f733a89d5003ac6b9d0c2ff99627cf998a5031  bloodtag-darwin-arm64
e118284ab604f4b9c29ffed52fd1721c8506c1b5a148ed25cff3206e3faccdf2  bloodtag-linux-arm64
74b7acff0b699f625780abae7197253559bc3354394e3994152b9d93422d56ac  bloodtag-linux-x64
```
