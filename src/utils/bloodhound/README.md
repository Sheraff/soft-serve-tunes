## bloodhound

Typo-tolerant search over lists, in a worker. The engine is written in [Blood](https://blood-lang.org) and is in `engine.js` as WebAssembly. This is built code: don't edit it here, and ESLint ignores it.

- source: https://github.com/Sheraff/bloodhound, version 0.1.0, commit `1517577`
- license: MIT
- needs WebAssembly SIMD: Chrome 91, Firefox 89, Safari 16.4

To update it, run `pnpm build` there and copy these files from `dist`:

```
0e6caf60cd3b6fb8fabeedd69760fee7a87fd4cfab3adb1ffb67d2b7b50131cd  client.js
756f8bc95e977875b5fb0250f34cd89123c69db64ad7bcba21f145417408ef56  engine.js
1f2f9528e69ec8b777427229d7a0698759488318749e2da6e0005922be266dd9  matcher.js
635057d1098968d2453a815af2ca20e85dd80778d9798e2d2a6d503d4f364ec7  text.js
71efacea070dcdb8febd5d4e6591d147557472f6291bf1ab6634ac8c68aae086  worker.js
fa3f5cd25b4f5cc95e4b2b457f6818eca42919d3ae4bc55dc78829e873b3129e  client.d.ts
288e59602e424bbada24c9e6f063bc8df65c5415b8f4de1767107788f5be0498  matcher.d.ts
44f8943e48dfcdb92595a6209d89642235f6aa460c9aa727482647cbebdbe60e  text.d.ts
```
