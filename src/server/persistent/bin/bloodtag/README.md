`bloodtag-linux-x64`, `bloodtag-linux-arm64` and `bloodtag-darwin-arm64` read tags, covers and durations of audio files, and print them as JSON. They replace the `music-metadata` package: the output has the same shape, except that covers are in base64.

- source: https://github.com/Sheraff/bloodtag, version 0.1.0, built by its CI from commit `4a43d47c2de3e4af96d30a8bdf1b99974e3323e5`
- license: [MIT](LICENSE)
- on linux they need glibc 2.34 (Debian 12), and AVX2 on x64. On macos they need version 15

```
86b5cfe4df933d7ff6690f13a1c024a1d46a18574fe5a593708f1b9bb0d3f88a  bloodtag-darwin-arm64
b970978e5224b96ed3303c298b7139945fd78c86b0c143e7e8dcafb36de02c45  bloodtag-linux-arm64
6bc6f6e2782a282c06c96ddbb3df61267b451be0200c5e8b9fefad3506f7ec53  bloodtag-linux-x64
```
