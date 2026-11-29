# Texture conversion

| Operation | Windows x64 | macOS ARM64 / Linux x64 |
| --- | --- | --- |
| PNG → DDS and mod texture builds | annotex | annotex |
| DDS → PNG | Microsoft texconv | Portable texconv CLI |

Annotex remains the encoder for BC1 masks, BC7 textures, mipmaps, LOD files and
normal/metal channel packing. It does not have a DDS reader or decode CLI.

DDS → PNG uses the standalone executable from
[Texconv-Custom-DLL v0.6.0](https://github.com/matyalatte/Texconv-Custom-DLL/releases/tag/v0.6.0)
on macOS ARM64 and Linux x64. The Windows download remains Microsoft texconv.
The portable executable includes its PNG/JPEG libraries and does not depend on
`libtexconv.dylib` / `libtexconv.so`, Wine, or a separate libpng/libjpeg install.
Linux needs glibc 2.29+ and GLIBCXX 3.4.26+; the published macOS baseline is 10.15+
(the ARM64 platform itself requires macOS 11+).

`convertToImage` calls `texconv -y -ft png -f R8G8B8A8_UNORM -o <folder> -- <input>`.
The explicit RGBA format allows libpng to write two-channel inputs such as BC5,
and `--` delimits filenames for the portable CLI (omitted for the older bundled
Windows executable). Export preserves stored channels;
it does not reverse annotex's normal/metal packing. Existing PNGs are overwritten.

## Installation and packaging

```sh
npm run tools:build -- --only texconv
npm run test:textures
npm run package:native
```

The normal `tools:build` also fetches texconv on macOS/Linux. The installer
`tools/fetch-texconv.py` pins each archive's URL and SHA-256, validates cached and
new downloads, and installs only these regular files:

- `external/bin/<platform>-<arch>/texconv` with executable permissions.
- `external/licenses/texconv/LICENSE`.
- `external/licenses/texconv/THIRD_PARTY_LICENSES.txt`.

The release and installed-file hashes are recorded in `external/native-tools.json`.
Native packaging requires both texture tools and, on macOS/Linux, both license
files. Each VSIX contains only its matching native binaries. Release validation
also rejects packages missing a texture executable or portable texconv notices.

The build-tools bundle contains annotex built from pinned source revision
`0b9798dde50a1c9bd3a7dc430eec451fb63c2b1b` (annotex `jakob/v1.3.0`).
The portability fixes are part of the published source; no local patch is needed.
The bundle version, source revision and executable checksum are recorded in the same
manifest. `--annotex-source ../annotex` builds the local portable checkout instead.

## Tests

`npm run test:textures` runs real converters without a VS Code window. It covers
BC1/BC7 encoding and DDS → PNG round trips with separate output directories,
spaces in paths, LOD dimensions, channel packing, alpha, and overwrite behavior.
Independent legacy DXT5, DX10 BC3/BC5, and legacy/DX10 RGBA fixtures check channel
values and partial blocks. Invalid and truncated DDS files must fail without
producing PNG. CI requires both tools so conversions cannot silently be skipped.
The VS Code command tests also exercise PNG → DDS and DDS → PNG context commands.
