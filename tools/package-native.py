"""Package the host's native tools without including Windows-only binaries."""
import argparse
import json
from pathlib import Path
import platform
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path)
    args = parser.parse_args()
    if sys.platform not in ['darwin', 'linux']:
        parser.error('Use the normal VSIX package command on Windows')
    arch = {'arm64': 'arm64', 'aarch64': 'arm64', 'x86_64': 'x64', 'amd64': 'x64'}.get(platform.machine().lower())
    if arch is None:
        parser.error('Supported architectures: arm64 and x64')
    target = f'{sys.platform}-{arch}'
    required = [ROOT / 'external/bin' / target / name for name in ['xmltest1800', 'xmltest117']]
    required += [ROOT / 'external/managed' / name / (name + '.dll') for name in ['FileDBReader', 'AnnoFCConverter']]
    if any(not file.is_file() for file in required):
        parser.error('Native tools are incomplete. Run npm run tools:build first.')
    for tool in required[:2]:
        try:
            capabilities = json.loads(subprocess.check_output([str(tool), '--capabilities'], text=True, stderr=subprocess.PIPE))
        except (OSError, subprocess.CalledProcessError, ValueError):
            parser.error(f'{tool.name} needs rebuilding with archive support')
        if capabilities.get('gameDataVersion') != 2:
            parser.error(f'{tool.name} needs rebuilding with archive support')

    version = json.loads((ROOT / 'package.json').read_text())['version']
    output = (args.out or ROOT / f'anno-modding-tools-{target}-{version}.vsix').resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    ignore = ROOT / 'build/native-tools' / ('package-' + target + '.ignore')
    ignore.parent.mkdir(parents=True, exist_ok=True)
    ignore.write_text((ROOT / '.vscodeignore').read_text() + f'''
external/*.exe
external/FileDBReader/**
external/build/**
external/bin/**
!external/bin/{target}/**
''')
    subprocess.run(['node', str(ROOT / 'node_modules/vsce/vsce'), 'package', '--pre-release',
                    '--target', target, '--ignoreFile', str(ignore), '--out', str(output)], cwd=ROOT, check=True)
    print(output)


if __name__ == '__main__':
    main()
