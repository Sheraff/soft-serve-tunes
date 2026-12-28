## bloodprint (linux)

`bloodprint-linux-x64` and `bloodprint-linux-arm64` are drop-in replacements for `fpcalc` that take about a third of the time. They decode mp3, aac, vorbis, flac and wav, and hand every other format to the original `fpcalc` below (through `FPCALC_FALLBACK`), so keep both.

- source: https://github.com/Sheraff/bloodprint, version 0.1.0, built by its CI from commit `09a5c4e`
- license: LGPL 2.1 or later (contains parts of FFmpeg)
- needs glibc 2.34 (Debian 12), and AVX2 on x64

```
af08d54138eec287c2fc5554a44cf21b03f0e75393719523df38891770900653  bloodprint-linux-x64
1f02b23807702434473ceb290ecf5d2e663f50ef37a1427aee3f42f86813e4ce  bloodprint-linux-arm64
```

## fpcalc

fpcalc binaries @ https://github.com/acoustid/chromaprint/releases
- linux: arm64, through `apt-get install libchromaprint-tools`
- macos: universal, through github chromaprint release

EDIT: chromaprint-linux-arm64 is now available in chromaprint releases, tested to be working on Debian 11 (though at the time of the test, libchromaprint-tools were already installed).

the arm64 build of chromaprint will be available in v1.6 (not yet released), but is already available from github as a build artifact of a github action

In the future obtaining the correct binary could be automated by requesting a JSON of the latest release (https://api.github.com/repos/acoustid/chromaprint/releases/latest) and comparing the filenames to data from `require('os').platform()` and `required('os').arch()`.