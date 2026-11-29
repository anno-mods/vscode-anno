"""Verify and execute the host rdm4 binary extracted from a finished VSIX."""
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
    if target not in ['win32-x64', 'linux-x64', 'darwin-arm64']:
        parser.error(f'Unsupported verification host: {target}')
    relative = 'rdm4-bin.exe' if sys.platform == 'win32' else f'bin/{target}/rdm4-bin'
    name = 'extension/external/' + relative
    with tempfile.TemporaryDirectory(prefix='anno VSIX model verification ') as temporary:
        external = Path(temporary) / 'external'
        with ZipFile(args.package) as package:
            names = package.namelist()
            binaries = [file for file in names if Path(file).name in ['rdm4-bin', 'rdm4-bin.exe']]
            if binaries != [name] or any('rdm4-bin-plant' in file for file in names):
                parser.error('VSIX must contain exactly one matching rdm4 executable and no retired plant tool')
            if not any(file.startswith('extension/external/licenses/rdm4/') and '/LICENSE' in file for file in names):
                parser.error('VSIX is missing the rdm4 license')
            data = package.read(name)
            manifest = json.loads(package.read('extension/external/native-tools.json'))['rdm4']
            if hashlib.sha256(data).hexdigest() != manifest['files'][relative]:
                parser.error('Packaged rdm4 does not match its build manifest')
            if sys.platform == 'darwin':
                valid = struct.unpack_from('<II', data) == (0xfeedfacf, 0x100000c)
            elif sys.platform == 'linux':
                valid = data[:5] == b'\x7fELF\x02' and struct.unpack_from('<H', data, 18)[0] == 62
            else:
                offset = struct.unpack_from('<I', data, 60)[0]
                valid = data[:2] == b'MZ' and data[offset:offset + 4] == b'PE\0\0' and struct.unpack_from('<H', data, offset + 4)[0] == 0x8664
            if not valid:
                parser.error(f'Packaged rdm4 has the wrong architecture for {target}')
            if sys.platform != 'win32' and not (package.getinfo(name).external_attr >> 16 & 0o111):
                parser.error('Packaged rdm4 is not executable')
            destination = external / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(data)
            destination.chmod(0o755)
        subprocess.run(['node', str(ROOT / 'node_modules/mocha/bin/mocha'), '--ui', 'tdd', '--timeout', '30000',
                        str(ROOT / 'out/test/suite/modelTools.test.js')], cwd=ROOT, check=True,
                       env={**os.environ, 'ANNO_MODEL_TOOLS': str(external), 'CI': '1'})
        print(f'Verified packaged {target} rdm4 from {manifest["revision"]}')


if __name__ == '__main__':
    main()
