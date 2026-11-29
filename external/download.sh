#!/bin/bash

set -euo pipefail

mkdir -p dl

# texconv.exe, MIT
curl -fL https://github.com/microsoft/DirectXTex/releases/download/sept2021/texconv.exe > ./texconv.exe

# annomod, rdm4 and annotex come from the versioned annomod-tools bundle.

rm -r ./dl

# guidranges
curl -fL https://raw.githubusercontent.com/anno-mods/GuidRanges/main/README.md > ./guidranges.md
