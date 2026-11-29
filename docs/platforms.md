# Native tools

macOS/Linux: Git, Python 3, CMake 3.16+, C++17, zlib headers. All platforms also need Rust/Cargo (CI pins 1.100.1).
Windows: Visual Studio C++ tools, CMake and Bazelisk (Bazel 6.5.0); run `npm run download` first.

```sh
npm run tools:build
npm test
```

Build local annomod changes:

```sh
npm run tools:build -- --only annomod --annomod-source ../anno-mod-loader
npm run compile
```

Tools: `external/bin/<platform>-<arch>/`, Windows `external/*.exe`.
Reload VS Code after rebuilding.
Set `anno.rdaFolder` (1800) or `anno.117.gamePath` (117).
Use `npm run package:native` on Windows, macOS or Linux. Pass `-- --target
<platform>-<arch>` to assert the expected host; this does not cross-compile.

FC/CF7 conversion uses `annomod fc`, including existing AnnoFCConverter `.cf7`
files; no separate FC converter or .NET runtime is required for FC conversion.
RDP conversion also uses annomod, with no FileDBReader or .NET installation.
Builds and packages require annomod's `fcVersion: 1` and `rdpVersion: 1` capabilities.


## Platform releases

`.github/workflows/main.yml` builds and tests three VSIX packages on separate
runners: `win32-x64`, `darwin-arm64` and `linux-x64`. Intel macOS is not built.
Every package uses `package.json` unchanged, so the extension ID remains
`JakobHarder.anno-modding-tools` and all packages have the same version.
Windows now has an explicit VSIX target as well.

The collection job validates the complete set, including each VSIX's identity,
version, platform and prerelease channel. It uploads a `marketplace-packages`
artifact. A `v<package.json version>` tag also creates a draft GitHub prerelease
containing all three VSIX files and the Windows command-line npm package.
Branch/PR runs only build and upload artifacts. The former `native.yml` jobs
are consolidated into this workflow.

Marketplace publishing is prepared but does not run on pushes or tags. To
publish later, manually run **Build & Release**, select the matching `vVERSION`
tag and enable `publish_marketplace` (defaults to false). The workflow rebuilds
and tests that tag on all platforms, validates all packages, then publishes the
existing VSIX files as prereleases under the same extension version. Publishing
is sequential, so a Marketplace error can leave some platforms uploaded; there
is no transactional upload across platforms.

Before the first Marketplace publish, configure Trusted Publishing for publisher
`JakobHarder`, repository `anno-mods/vscode-anno`, workflow `main.yml` and GitHub
environment `marketplace`. The publish job uses `id-token: write` and the current
`@vscode/vsce` publishing CLI with `--oidc`; it does not use a stored PAT or the
older CLI used for local packaging. No Marketplace credentials or settings are
changed by these repository edits. See the [official publishing instructions](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#publish-with-github-actions-and-trusted-publishing).

The annomod source pin includes native FC conversion support.

## Texture conversion

`tools:build` builds annotex from a pinned source revision on all three platforms;
`package:native` requires both the encoder and decoder. The bundled portability patch fixes the
CMake link target, makes OpenMP optional, fixes standard C++ declarations and
initializes DDS bit depth. Its checksum is recorded in `native-tools.json`.
Apple Clang uses serial encoding without an extra OpenMP runtime.

To build the adjacent annotex checkout (which must contain the portability fixes):

```sh
npm run tools:build -- --only annotex --annotex-source ../annotex
```

PNG → DDS and mod texture builds use annotex, including BC1/BC7, mipmaps,
LODs and normal/metal channel packing. DDS → PNG uses Windows texconv on Windows
and the standalone Texconv-Custom-DLL v0.6.0 executable on macOS ARM64 / Linux x64.
`tools:build` downloads the matching release, verifies its pinned SHA-256, and
installs only the CLI plus its required license notices. No Wine, shared texconv
library, or separate PNG/JPEG installation is needed. Linux requires glibc 2.29+
and GLIBCXX 3.4.26+.

To fetch just the decoder, run `npm run tools:build -- --only texconv`.
Run `npm run test:textures` to test native encoding and decoding without launching
VS Code. CI requires both tools and runs these tests on every platform.
See [texture-tools.md](texture-tools.md) for conversion and packaging details.

## Model conversion

One upstream `rdm4-bin` replaces the legacy model and fake-plant binaries for
RDM → GLB commands, glTF → RDM commands and mod model builds. `tools:build`
builds it from the fork commit `7bf3fe772f6a9f3ace091e24666b58094bd5045d`, the
upstream-based `jakobharder/rdm4` revision released as
`jakob/0.12.0-alpha.1-jakob1`.

The build uses the locked Cargo dependencies and the host target:
`aarch64-apple-darwin`, `x86_64-unknown-linux-gnu`, or `x86_64-pc-windows-msvc`.
Windows also requires the Visual C++ x64 runtime when using the extension.
Native packages require rdm4 0.12.0-alpha.1-jakob1 and its MIT license; old versions
cannot silently be packaged. Retired `rdm4-bin-plant` files are excluded even
when left over in a developer's local installation.

```sh
npm run tools:build -- --only rdm4
# Or use the synchronized local checkout:
npm run tools:build -- --only rdm4 --rdm4-source ../rdm4
npm run test:models
```

Tests run the real extension model builder and native binary without opening
VS Code: ordinary models, material groups, LOD selection, animations, paths with
spaces, and plant vertex colors. CI requires the binary on every platform and
runs this suite before packaging and again with the executable extracted from
the finished VSIX. The package check verifies its architecture and manifest hash. The VS Code suite also exercises both context
commands and output-file preservation.

Plants retain the `plantPattern` option and plant vertex format, but now consume
real glTF `COLOR_0` and `COLOR_1`. Models authored for the old fake-plant converter
must export these two color attributes; skin weights are no longer duplicated
into plant colors. There is no compatibility fallback. The standalone upstream
CLI's embedded DDS conversion remains Windows-only; the extension's separate
DDS → PNG commands use portable texconv.

## Particle effects (RDP)

RDP → raw XML and XML → RDP use the native `annomod rdp` codec. The editor
continues to simplify particle/tick arrays for editing and expands that XML when
building `.rdp.xml` files. Existing simplified files remain supported.

The codec reads the game's abbreviated `</>` closing tags and typed little-endian
particle/tick arrays. Integer ranges and binary lengths are checked before writing.
Conversions use isolated temporary XML. Context commands select an unused output
name; mod builds atomically replace their previous output after successful conversion.

Run `npm run test:rdp` for legacy FileDBReader compatibility and raw/simplified XML
round trips. CI repeats these checks with annomod extracted from each finished
VSIX. FileDBReader binaries, interpreter files and managed assemblies are excluded
from both VSIX and command-line packages, including stale local copies.
