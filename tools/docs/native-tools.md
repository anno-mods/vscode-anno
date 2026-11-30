# Native tools

Normal setup downloads the **annomod-tools v3.0.0-alpha.1** bundle containing
`annomod`, `rdm4-bin` and `annotex`. Python 3 is required to install tools;
Git, CMake, Rust and a C++ compiler are not required for this path.
On Windows, run `npm run download` first for the separate texconv editor decoder.

```sh
npm run tools:build
npm test
```

The installer checks the release checksum, complete manifest, payload hashes,
licenses and host architecture. An unavailable release fails explicitly.
Before publishing v3.0.0-alpha.1, use a locally packaged bundle with its adjacent
`.sha256` file:

```sh
npm run tools:build -- --tools-archive /path/to/annomod-tools-darwin-arm64.zip
```

`ANNO_BUILD_TOOLS_ARCHIVE` provides the same override for CI. `--tools-version`
selects an exact release; the checked-in default pins the compatible toolset.
`tools/fetch_build_tools.py` is vendored unchanged from anno-mod-loader;
see `tools/fetch_build_tools.UPSTREAM` when updating it.

For local annomod development, explicitly build the adjacent checkout:

```sh
npm run tools:build -- --only annomod --annomod-source ../anno-mod-loader
npm run compile
```

Source builds require Git and C++17/zlib headers (macOS/Linux), or Visual Studio
C++ tools and Bazelisk (Windows). Local annotex builds additionally need CMake;
local rdm4 builds need Rust/Cargo. These are development-only alternatives.
The annomod recipe includes tooling-only annobuild and libyaml, and records their
source hashes and license notices alongside the independent embedded engines.

Tools install to `external/bin/<platform>-<arch>/`, or `external/*.exe` on Windows.
Reload VS Code after updating tools. Set `anno.1800.gamePath` (1800) or
`anno.117.gamePath` (117). `npm run package:native -- --target <platform>-<arch>`
asserts the host target; it does not cross-compile.

FC/CF7 and RDP conversion use annomod without .NET. Packaging requires
`fcVersion: 1`, `rdpVersion: 1`, `gameDataVersion: 2`, and `buildVersion: 1`.
Deploy uses `annomod build`, streams diagnostics, and requests cooperative native
cancellation so converters stop and staging is cleaned before the process exits. See [Deploy Mods](../../docs/tools/deploy.md).


## Platform releases

`.github/workflows/main.yml` builds and tests three VSIX packages on separate
runners: `win32-x64`, `darwin-arm64` and `linux-x64`. Intel macOS is not built.
Every package uses `package.json` unchanged, so the extension ID remains
`JakobHarder.anno-modding-tools` and all packages have the same version.
Windows now has an explicit VSIX target as well.

The collection job validates the complete set, including each VSIX's identity,
version, platform and release channel. It uploads a `marketplace-packages`
artifact. A `v<package.json version>` tag also creates a draft GitHub prerelease
containing all three VSIX files and the Windows command-line npm package.
Branch/PR runs only build and upload artifacts. The former `native.yml` jobs
are consolidated into this workflow.

Publishing a full GitHub release automatically rebuilds and tests all three
platforms and publishes stable packages to Marketplace. This covers publishing a
draft as a full release and promoting a GitHub prerelease to a full release.
Pushes, tags and GitHub prereleases do not publish to Marketplace automatically.

To publish a Marketplace prerelease, manually run **Build & Release**, select the
matching `vVERSION` tag and enable `publish_marketplace`. A version already
published to Marketplace as a prerelease needs a new numeric version for the
stable release. Uploads across platforms are not transactional; a publishing
error can leave some platforms uploaded.

Marketplace publishing waits for `jakobharder` to approve the `marketplace`
environment, including on their own release runs. Administrator deployment
bypass is disabled. Only `jakobharder` can create, move or delete `v*` tags.
Repository administrators retain access to change these protections.

Trusted Publishing is configured for publisher `JakobHarder`, repository
`anno-mods/vscode-anno`, workflow `main.yml` and environment `marketplace`.
The publish job uses `id-token: write` and the current `@vscode/vsce` CLI with
`--oidc`; no stored PAT is needed. See the [official publishing instructions](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#publish-with-github-actions-and-trusted-publishing).

The annomod bundle pin includes native build, archive access, FC and RDP support.

## Texture conversion

`tools:build` installs annotex 1.3.0 from the build-tools bundle, built from source revision
`0b9798dde50a1c9bd3a7dc430eec451fb63c2b1b` (`jakob/v1.3.0`). The portability
fixes are included in that repository; no extension-side patch is applied.
`package:native` requires both the encoder and decoder. Apple Clang uses serial
encoding without an extra OpenMP runtime, with a macOS 11 deployment target.

To optionally build an adjacent annotex development checkout:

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
installs it from the versioned bundle, built from the fork commit `7bf3fe772f6a9f3ace091e24666b58094bd5045d`, the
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
continues to simplify particle/tick arrays for editing; annomod expands simplified
XML during native mod builds. Existing simplified files remain supported.

The codec reads the game's abbreviated `</>` closing tags and typed little-endian
particle/tick arrays. Integer ranges and binary lengths are checked before writing.
Conversions use isolated temporary XML. Context commands select an unused output
name; mod builds atomically replace their previous output after successful conversion.

Run `npm run test:rdp` for legacy FileDBReader compatibility and raw/simplified XML
round trips. CI repeats these checks with annomod extracted from each finished
VSIX. FileDBReader binaries, interpreter files and managed assemblies are excluded
from both VSIX and command-line packages, including stale local copies.
