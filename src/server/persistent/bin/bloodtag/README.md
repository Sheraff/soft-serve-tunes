`bloodtag-linux-x64`, `bloodtag-linux-arm64` and `bloodtag-darwin-arm64` read tags, covers and durations of audio files, and print them as JSON. They replace the `music-metadata` package: the output has the same shape, except that covers are in base64.

- source: https://github.com/Sheraff/bloodtag, version 0.1.0, built by its CI from commit `f8d673b` (`bloodtag-darwin-arm64` is still from `eee89a1`)
- license: [MIT](LICENSE)
- on linux they need glibc 2.34 (Debian 12), and AVX2 on x64. On macos they need version 15

```
072f503518a438e74c20e759d88be0c60250117e6e271f42621f3fd43e30cfee  bloodtag-darwin-arm64
9ca596e1f1825cc91b24ba9f16073b3fd2e69c9e4528bade7df0a394dedb2a79  bloodtag-linux-arm64
fea4031a174068e32488503f3df92289e9e55ffad7639f68af9182124d1b1a67  bloodtag-linux-x64
```
