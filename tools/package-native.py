"""Package native tools for the host OS/architecture with an explicit VSIX target."""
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
    parser.add_argument('--channel', choices=['prerelease', 'release'], default='prerelease')
    parser.add_argument('--target', help='Expected host target; refuses to label binaries for a different platform')
    args = parser.parse_args()
    if sys.platform not in ['win32', 'darwin', 'linux']:
        parser.error('Supported platforms: Windows, macOS and Linux')
    arch = {'arm64': 'arm64', 'aarch64': 'arm64', 'x86_64': 'x64', 'amd64': 'x64'}.get(platform.machine().lower())
    if arch is None:
        parser.error('Supported architectures: arm64 and x64')
    target = f'{sys.platform}-{arch}'
    if args.target and args.target != target:
        parser.error(f'Cannot package {args.target} using {target} binaries')
    windows = sys.platform == 'win32'
    if windows and arch != 'x64':
        parser.error('Bundled Windows converters require win32-x64')
    required = [ROOT / 'external/annomod.exe' if windows else ROOT / 'external/bin' / target / 'annomod']
    required.append(ROOT / 'external/licenses/annomod/libyaml/LICENSE')
    required.append(ROOT / 'external/annotex.exe' if windows else ROOT / 'external/bin' / target / 'annotex')
    required.append(ROOT / 'external/texconv.exe' if windows else ROOT / 'external/bin' / target / 'texconv')
    required.append(ROOT / 'external/rdm4-bin.exe' if windows else ROOT / 'external/bin' / target / 'rdm4-bin')
    if not list((ROOT / 'external/licenses/rdm4').rglob('LICENSE*')):
        parser.error('Missing rdm4 license. Run npm run tools:build first.')
    if not windows:
        required += [ROOT / 'external/licenses/texconv' / name for name in ['LICENSE', 'THIRD_PARTY_LICENSES.txt']]
    if any(not file.is_file() for file in required):
        parser.error('Native tools are incomplete. Run npm run tools:build first.')
    for tool in required[:1]:
        try:
            capabilities = json.loads(subprocess.check_output([str(tool), '--capabilities'], text=True, stderr=subprocess.PIPE))
        except (OSError, subprocess.CalledProcessError, ValueError):
            parser.error(f'{tool.name} needs rebuilding with Anno 2070, native build, archive, FC and RDP support')
        if capabilities.get('checkVersion') != 1 or 'check' not in capabilities.get('commands', []):
            parser.error(f'{tool.name} needs rebuilding with mod check support')
        if capabilities.get('tool') != 'annomod' or capabilities.get('fcVersion') != 1 or capabilities.get('rdpVersion') != 1 or capabilities.get('gameDataVersion') != 2 or capabilities.get('targetVersion', 0) < 1 or capabilities.get('buildVersion') != 1 or not {'1800', '117'} <= capabilities.get('games', {}).keys() or not {'patch', 'diff', 'show'} <= set(capabilities.get('games', {}).get('2070', {}).get('commands', [])):
            parser.error(f'{tool.name} needs rebuilding with Anno 2070, native build, archive, FC and RDP support')

    rdm = ROOT / 'external/rdm4-bin.exe' if windows else ROOT / 'external/bin' / target / 'rdm4-bin'
    try:
        if subprocess.check_output([str(rdm), '--version'], text=True).strip() != 'rdm4-bin 0.12.0-alpha.1-jakob1':
            parser.error('rdm4 needs rebuilding from the pinned source')
    except (OSError, subprocess.CalledProcessError):
        parser.error('rdm4 cannot run on this platform; rebuild native tools')

    version = json.loads((ROOT / 'package.json').read_text())['version']
    output = (args.out or ROOT / f'anno-modding-tools-{target}-{version}.vsix').resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    ignore = ROOT / 'build/native-tools' / ('package-' + target + '.ignore')
    ignore.parent.mkdir(parents=True, exist_ok=True)
    native_names = ['annomod', 'annotex', 'texconv', 'rdm4-bin']
    if windows:
        platform_ignore = ('external/bin/**\nexternal/managed/**\nexternal/*.exe\n' +
            '\n'.join(f'!external/{name}.exe' for name in native_names) + '\n')
    else:
        platform_ignore = ('external/*.exe\nexternal/FileDBReader/**\nexternal/build/**\nexternal/bin/**\n' +
            '\n'.join(f'!external/bin/{target}/{name}' for name in native_names) + '\n')
    ignore.write_text((ROOT / '.vscodeignore').read_text() + '\n' + platform_ignore)
    subprocess.run(['node', str(ROOT / 'node_modules/vsce/vsce'), 'package',
                    *(['--pre-release'] if args.channel == 'prerelease' else []),
                    '--target', target, '--ignoreFile', str(ignore), '--out', str(output)], cwd=ROOT, check=True)
    print(output)


if __name__ == '__main__':
    main()
