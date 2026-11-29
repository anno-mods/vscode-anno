"""Run RDP conversions using annomod extracted from a VSIX without any managed tools."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import struct
import subprocess
import sys
import tempfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('package', type=Path)
    args = parser.parse_args()
    arch = {'arm64': 'arm64', 'aarch64': 'arm64', 'x86_64': 'x64', 'amd64': 'x64'}.get(platform.machine().lower())
    target = f'{sys.platform}-{arch}'
    relative = 'annomod.exe' if sys.platform == 'win32' else f'bin/{target}/annomod'
    name = 'extension/external/' + relative
    with tempfile.TemporaryDirectory(prefix='anno VSIX RDP ') as temporary:
        external = Path(temporary) / 'external'
        with ZipFile(args.package) as package:
            if any(file.startswith(('extension/external/FileDBReader/', 'extension/external/managed/',
                                    'extension/external/licenses/FileDBReader/')) for file in package.namelist()):
                parser.error('VSIX contains retired managed tools')
            data = package.read(name)
            manifest = json.loads(package.read('extension/external/native-tools.json'))
            if 'FileDBReader' in manifest or hashlib.sha256(data).hexdigest() != manifest['annomod']['files'][relative]:
                parser.error('VSIX has a stale native tools manifest')
            if target == 'darwin-arm64':
                valid = struct.unpack_from('<II', data) == (0xfeedfacf, 0x100000c)
            elif target == 'linux-x64':
                valid = data[:5] == b'\x7fELF\x02' and struct.unpack_from('<H', data, 18)[0] == 62
            elif target == 'win32-x64':
                offset = struct.unpack_from('<I', data, 60)[0]
                valid = data[:2] == b'MZ' and data[offset:offset + 4] == b'PE\0\0' and struct.unpack_from('<H', data, offset + 4)[0] == 0x8664
            else:
                parser.error(f'Unsupported target: {target}')
            if not valid or sys.platform != 'win32' and not (package.getinfo(name).external_attr >> 16 & 0o111):
                parser.error('Packaged annomod has the wrong architecture or executable permissions')
            destination = external / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(data)
            destination.chmod(0o755)
        subprocess.run(['node', str(ROOT / 'node_modules/mocha/bin/mocha'), '--ui', 'tdd', '--timeout', '30000',
                        str(ROOT / 'out/test/suite/rdpTools.test.js')], cwd=ROOT, check=True,
                       env={**os.environ, 'ANNO_RDP_TOOLS': str(external), 'CI': '1'})
        print(f'Verified packaged {target} RDP codec without FileDBReader or a managed runtime')


if __name__ == '__main__':
    main()
