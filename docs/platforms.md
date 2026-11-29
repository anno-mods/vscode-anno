# Native tools: macOS/Linux

Requires Git, Python 3, C++17 and the .NET 10 SDK. Linux also needs `curl`, `unzip` and zlib headers (`zlib1g-dev`).

```sh
npm ci
npm run tools:build
npm test
npm run package:native
```

To use our local xmltest checkouts instead of pinned releases:

```sh
npm run tools:build -- --only xmltest117 xmltest1800 \
  --xmltest117-source ../anno-mod-loader \
  --xmltest1800-source ../anno-mod-loader-1800
npm run compile
```

Tools land in `external/bin/<platform>-<arch>/` and `external/managed/`. Reload VS Code after rebuilding.
Set `anno.rdaFolder` (1800) or `anno.117.gamePath` (117) to the game data folder.
