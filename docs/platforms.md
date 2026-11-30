# Platforms

The plugin includes native converters for these systems:

| System | Architecture | Requirements |
| --- | --- | --- |
| Windows | x64 | Visual C++ x64 runtime for model conversion |
| macOS | Apple Silicon | macOS 13.3 or later |
| Linux | x64 | glibc 2.35+ (Ubuntu 22.04+) and GLIBCXX 3.4.26+ for texture decoding |

Intel macOS packages are not provided.

## Install from VSIX

Install from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=JakobHarder.anno-modding-tools), or download the matching `.vsix` from the [extension releases](https://github.com/anno-mods/vscode-anno/releases).

In VS Code, run `Extensions: Install from VSIX...` and select the file. Reload the window after installation.
The packaged plugin needs no separate Python, Node, .NET, or Wine installation.

## Command-Line Builds

For builds outside VS Code, download the matching **annomod-tools** bundle from the [modloader releases](https://github.com/jakobharder/anno-mod-loader/releases).
See [Deploy Mods](tools/deploy.md) for commands and CI setup.

Building the extension or converters from source? See [Native Tool Development](https://github.com/anno-mods/vscode-anno/blob/main/tools/docs/native-tools.md).
