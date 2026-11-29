#!/bin/bash

set -euo pipefail

mkdir -p dl

# texconv.exe, MIT
curl -fL https://github.com/microsoft/DirectXTex/releases/download/sept2021/texconv.exe > ./texconv.exe

# annomod is built from pinned sources with tools/build-native.py.

# rdm4 (models and plants) is built from pinned sources with tools/build-native.py.

# annotex / bc7enc, MIT, is built from pinned sources with tools/build-native.py.

rm -r ./dl

# guidranges
curl -fL https://raw.githubusercontent.com/anno-mods/GuidRanges/main/README.md > ./guidranges.md
