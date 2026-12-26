`bloodtag-linux-x64`, `bloodtag-linux-arm64` and `bloodtag-darwin-arm64` read tags, covers and durations of audio files, and print them as JSON. They replace the `music-metadata` package: the output has the same shape, except that covers are in base64.

- source: https://github.com/Sheraff/bloodtag, version 0.1.0, built by its CI from commit `9468803`
- license: [MIT](LICENSE)
- on linux they need glibc 2.34 (Debian 12), and AVX2 on x64. On macos they need version 15

```
864583b7a687aeba3eb260a2ba0fae283a834a95e0b3e8c490bf7a70aedd5254  bloodtag-darwin-arm64
3d756545a7f56ff47fe9bb4f1e487eb7dea17ecf9d35e5fb106a96245d1f532e  bloodtag-linux-arm64
a6ee48519011a1fb66f160ea315acddb3194b71f037b3c425b736b30766c913e  bloodtag-linux-x64
```
