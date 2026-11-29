#!/bin/bash

set -euo pipefail

mkdir -p dl

# texconv.exe, MIT
curl -fL https://github.com/microsoft/DirectXTex/releases/download/sept2021/texconv.exe > ./texconv.exe

# annomod is built from pinned sources with tools/build-native.py.

# FileDBReader.exe, 2.3+2, informal permission to bundle with the extension
curl -fL https://github.com/jakobharder/FileDBReader/releases/download/v2.3%2B2/FileDBReader.zip > ./dl/FileDBReader.zip
unzip -o ./dl/FileDBReader.zip

# rdm4 (models and plants) is built from pinned sources with tools/build-native.py.

# annotex / bc7enc, MIT, is built from pinned sources with tools/build-native.py.

rm -r ./dl

# guidranges
curl -fL https://raw.githubusercontent.com/anno-mods/GuidRanges/main/README.md > ./guidranges.md
