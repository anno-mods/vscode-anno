# Anno Modding Tools

Create mods for Anno 117, 1800, 2070 directly in VS Code.

- [Get Started](https://anno-mods.github.io/vscode-anno/get-started/)
- [Documentation](https://anno-mods.github.io/vscode-anno)
- [Changelog](https://github.com/anno-mods/vscode-anno/blob/main/CHANGELOG.md)
- [Report an Issue](https://github.com/anno-mods/vscode-anno/issues)

## Features

- Find assets with GUID suggestions, inline names and Go to Definition.
- Get template-aware XML completion and validation for Anno 117 and Anno 1800.
- Preview patch results and diagnose errors with live ModOp analysis.
- Deploy mods and convert models and textures. Available tools vary by game and platform.

## Quick Start

1. Open a mod folder containing `modinfo.json` or `modinfo.jsonc`.
2. In Settings, search for `anno` and set your game's **Game Path** and **Mods Folder**.
3. Use the Explorer's right-click menu for Anno tools, or run `Anno: Create Mod from Template` from the Command Palette.

See [Setup](https://anno-mods.github.io/vscode-anno/setup/) for game paths and settings, or the [Community Modding Guide](https://github.com/anno-mods/modding-guide#readme) for tutorials.

Native tools are included for Windows x64, macOS Apple Silicon and Linux x64; see [platform requirements](https://anno-mods.github.io/vscode-anno/platforms/).
For command-line builds and CI, see [Deploy Mods](https://anno-mods.github.io/vscode-anno/tools/deploy/).

## Community GUID Ranges

Community GUID reservations for Anno 117 and Anno 1800 update from [GitHub](https://github.com/anno-mods/GuidRanges) at most once daily; no workspace contents are sent.
Disable `anno.guidRanges.autoUpdate` in user settings to opt out.

## Credits

This is a personal project and not an official product of Ubisoft.
Anno is a trademark of Ubisoft Entertainment in the US and/or other countries.

Thanks to the [original modloader author](https://github.com/magicalcookie/anno1800-mod-loader) and the projects used by this extension:
[rdm4](https://github.com/lukts30/rdm4), [gltf-import-export](https://github.com/najadojo/gltf-import-export),
[annomod](https://github.com/jakobharder/anno-mod-loader), and [bc7enc_rdo](https://github.com/richgel999/bc7enc_rdo) (the basis for annotex).
