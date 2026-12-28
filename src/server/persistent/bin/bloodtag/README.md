`bloodtag-linux-x64`, `bloodtag-linux-arm64` and `bloodtag-darwin-arm64` read tags, covers and durations of audio files, and print them as JSON. They replace the `music-metadata` package: the output has the same shape, except that covers are in base64.

- source: https://github.com/Sheraff/bloodtag, version 0.1.0, built by its CI from commit `ca229f5`
- license: [MIT](LICENSE)
- on linux they need glibc 2.34 (Debian 12), and AVX2 on x64. On macos they need version 15

```
2af287a0f5d27fb19745fb76db87a87ceb547c1a49bd62f74bf553af3c7f1266  bloodtag-darwin-arm64
f9c45195197afa912589d1c98a21223770c64e12805c6a67607b50b474f78a4c  bloodtag-linux-arm64
f3ae078798e50858912634a7d7819c3a9acd9e180d7f00be622df46773c81849  bloodtag-linux-x64
```
