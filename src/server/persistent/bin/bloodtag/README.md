`bloodtag-linux-x64`, `bloodtag-linux-arm64` and `bloodtag-darwin-arm64` read tags, covers and durations of audio files, and print them as JSON. They replace the `music-metadata` package: the output has the same shape, except that covers are in base64.

- source: https://github.com/Sheraff/bloodtag, version 0.1.0, built by its CI from commit `eee89a1`
- license: [MIT](LICENSE)
- on linux they need glibc 2.34 (Debian 12), and AVX2 on x64. On macos they need version 15

```
072f503518a438e74c20e759d88be0c60250117e6e271f42621f3fd43e30cfee  bloodtag-darwin-arm64
37ba1300b603c6f3d40acce46dbabbc5a75b6c00335871db210f42a8465e5608  bloodtag-linux-arm64
268c18d3b8b23e2322dc281ea78574dc58253bcd2771bfd6d8e4915c09640c31  bloodtag-linux-x64
```
