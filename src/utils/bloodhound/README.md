## bloodhound

Typo-tolerant search over lists, in a worker. The engine is written in [Blood](https://blood-lang.org) and is in `engine.js` as WebAssembly. This is built code: don't edit it here, and ESLint ignores it.

- source: https://github.com/Sheraff/bloodhound, version 0.1.0, commit `06a5d6f`
- license: MIT
- needs WebAssembly SIMD: Chrome 91, Firefox 89, Safari 16.4

To update it, run `pnpm build` there and copy these files from `dist`:

```
0e6caf60cd3b6fb8fabeedd69760fee7a87fd4cfab3adb1ffb67d2b7b50131cd  client.js
9bcc6d5a2218ef98d567c18ff232bb88c1ec61570cba602f43c9005f1d56b75b  engine.js
d29b701ba03e7ab56886841124662beb25404c64db1c601b0a91f8eb10684330  matcher.js
2163db0b92ab12616eb36408af921ca2ee22d685f978faffc2161aee58279f1f  text.js
71efacea070dcdb8febd5d4e6591d147557472f6291bf1ab6634ac8c68aae086  worker.js
fa3f5cd25b4f5cc95e4b2b457f6818eca42919d3ae4bc55dc78829e873b3129e  client.d.ts
288e59602e424bbada24c9e6f063bc8df65c5415b8f4de1767107788f5be0498  matcher.d.ts
1046e6bde23b7f50514dcaaee7c5754ff722561564db145625a1a31df2f68afb  text.d.ts
```
