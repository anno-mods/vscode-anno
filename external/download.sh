#!/bin/bash

set -euo pipefail

mkdir -p dl

# texconv.exe, MIT (DirectXTex may2026)
curl -fL https://github.com/microsoft/DirectXTex/releases/download/may2026/texconv.exe > ./texconv.exe
echo "dcfdec10244e02cf5037fba089c55fb7e1326b1c8181742d77d15fa5cb5eef06  texconv.exe" | sha256sum --check --status

mkdir -p licenses/texconv
curl -fL https://raw.githubusercontent.com/microsoft/DirectXTex/may2026/LICENSE > licenses/texconv/DirectXTex.LICENSE

# annomod, rdm4 and annotex come from the versioned annomod-tools bundle.

rm -r ./dl

# guidranges
curl -fL https://raw.githubusercontent.com/anno-mods/GuidRanges/main/1800/guids.md > ./guidranges.md
curl -fL https://raw.githubusercontent.com/anno-mods/GuidRanges/main/117/guids.md > ./guidranges-117.md
