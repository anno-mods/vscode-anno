# Native tools

macOS/Linux: Git, Python 3, C++17, zlib headers and .NET 10 SDK.
Windows: Visual Studio C++ tools and Bazelisk; run `npm run download` first.

```sh
npm run tools:build
npm test
```

Build local annokit changes:

```sh
npm run tools:build -- --only annokit --annokit-source ../anno-mod-loader
npm run compile
```

Tools: `external/bin/<platform>-<arch>/`, Windows `external/annokit.exe`,
converters `external/managed/`. Reload VS Code after rebuilding.
Set `anno.rdaFolder` (1800) or `anno.117.gamePath` (117).
Use `npm run package:native` on macOS/Linux.
