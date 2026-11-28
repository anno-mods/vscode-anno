# macOS and Linux

XML editing, auto includes, outlines, imports and localization work on all platforms.
Native tools add patch validation, diffs and conversions. Windows keeps its existing tools.

| Feature | macOS / Linux |
| --- | --- |
| Patch validation, diffs, asset previews | Native xmltest for each game |
| FC / CF7 conversion | Portable AnnoFCConverter |
| RDP / XML conversion | Portable FileDBReader |
| RDA extraction | Portable RdaConsole |
| PNG / DDS conversion | Native texture tools still needed |
| RDM / glTF conversion | Native model tools still needed |

Managed converters need the .NET 10 runtime. Their builds use AnyCPU assemblies;
the old Windows FileDBReader dependency is x64 and cannot run on ARM Macs.
Commands requiring missing tools are hidden. Deployment stops with an error if a
source file needs an unavailable converter. Existing DDS/RDM files can be copied.

## Local setup

Install Git, Python 3, a C++17 compiler and the .NET 10 SDK. On Linux, also install
`curl` and `unzip`. On macOS, install the Xcode command line tools.

```sh
npm ci
npm run tools:build
npm test
npm run package:native
```

The build script fetches pinned sources into `build/native-tools/`. It builds
xmltest into `external/bin/<platform>-<arch>/`, and portable converters into
`external/managed/`. These are local build products and are not committed.
The native package command includes only this host's native binaries and the managed
converters, and marks the VSIX as a prerelease for its platform.
Sources, compatibility changes and executable hashes are recorded in
`external/native-tools.json`. Reload the extension after building tools.

To build only XML tools, without the .NET SDK:

```sh
npm run tools:build -- --only xmltest117 xmltest1800
```

The XML tools target macOS 11 or later. Managed converters require an OS supported
by .NET 10. Linux builds target the distribution they are built on; the prepared
CI build uses Ubuntu 22.04 as its baseline. Build on the host architecture (x64 or
arm64); the script does not cross-compile.

Set `anno.rdaFolder` (1800) or `anno.117.gamePath` (117) to the game installation
or extracted data. Both read RDA files from `maindata/` on demand.
For 117, a Steam/Proton installation must contain `Bin/Win64/Anno117.exe` and
`maindata/config.rda`. For 1800, you can also select a folder of `.rda` files.
Partial selections work: each file comes from the highest-numbered archive
containing it. Files absent from that selection remain unavailable.
Folder-specific settings are supported, including workspaces with both games.

## Checks

The extension-host suite runs real XML patch, FC, RDP and RDA round trips when their
tools are available. Texture conversion tests remain skipped without native texture
tools. The native CI workflow builds and tests macOS and Linux packages; it must be
run before publishing them. A native VSIX must include its matching
`external/bin/<platform>-<arch>/` directory and the managed converters.

The current preparation was tested locally on an ARM Mac. Linux and Intel Mac
builds still need verification. No native packages have been published yet.
