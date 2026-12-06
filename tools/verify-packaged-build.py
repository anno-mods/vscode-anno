"""Build a source mod using the three native tools extracted from a finished VSIX."""
import argparse
import hashlib
import json
from pathlib import Path
import platform
import struct
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from zipfile import ZipFile
import zlib

from fetch_build_tools import binary_matches

ROOT = Path(__file__).resolve().parents[1]


def png():
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 16, 8, 8, 6, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress((b'\0' + bytes([80, 120, 200, 160]) * 16) * 8)) + chunk(b'IEND', b''))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('package', type=Path)
    args = parser.parse_args()
    arch = {'arm64': 'arm64', 'aarch64': 'arm64', 'x86_64': 'x64', 'amd64': 'x64'}.get(platform.machine().lower())
    target = f'{sys.platform}-{arch}'
    bundle_target = ('windows' if sys.platform == 'win32' else sys.platform) + '-' + str(arch)
    if bundle_target not in ('windows-x64', 'linux-x64', 'darwin-arm64'):
        parser.error('Unsupported verification host: ' + target)
    with tempfile.TemporaryDirectory(prefix='anno VSIX native build ') as directory:
        root = Path(directory).resolve()
        tools = root / 'tools'
        tools.mkdir()
        with ZipFile(args.package) as package:
            manifest = json.loads(package.read('extension/external/native-tools.json'))
            for key, binary in (('annomod', 'annomod'), ('rdm4', 'rdm4-bin'), ('annotex', 'annotex')):
                filename = binary + ('.exe' if sys.platform == 'win32' else '')
                relative = filename if sys.platform == 'win32' else f'bin/{target}/{filename}'
                data = package.read('extension/external/' + relative)
                if hashlib.sha256(data).hexdigest() != manifest[key]['files'][relative] or not binary_matches(data, bundle_target):
                    parser.error('Native build tool hash or architecture mismatch: ' + binary)
                if not any(name.startswith('extension/external/licenses/' + key + '/') for name in package.namelist()):
                    parser.error('Missing native build license: ' + binary)
                path = tools / filename
                path.write_bytes(data)
                path.chmod(0o755)
        executable = tools / ('annomod.exe' if sys.platform == 'win32' else 'annomod')
        capabilities = json.loads(subprocess.check_output([str(executable), '--capabilities'], text=True))
        if capabilities.get('buildVersion') != 1 or capabilities.get('checkVersion') != 1:
            parser.error('Packaged annomod does not support native builds and mod checks')
        source = root / 'source mod'
        models = source / 'data/models'
        models.mkdir(parents=True)
        (source / 'modinfo.json').write_text(json.dumps({'ModID': 'packaged-build-test', 'Version': '1.0.0', 'Category': {'English': 'Test'},
            'ModName': {'English': 'Packaged build'}}), encoding='utf-8')
        (models / 'sample_tree.gltf').write_bytes((ROOT / 'src/test/suite/data/models/plant-colors.gltf').read_bytes())
        (models / 'sample_diff.png').write_bytes(png())
        (models / 'base.cfg').write_text('<Config><Name>original</Name></Config>', encoding='utf-8')
        (models / 'variant.cfg.yaml').write_text('variant:\n  source: base.cfg\n  modifications:\n    - xpath: //Config\n      Name: variant\n', encoding='utf-8')
        command = [str(executable), 'build', str(source / 'modinfo.json'), '--output', str(root / 'out')]
        subprocess.run(command, check=True)
        output = root / 'out/[Test] Packaged build/data/models'
        if not (output / 'rdm/sample_tree_lod0.rdm').is_file() or not (output / 'maps/sample_diff_2.dds').is_file():
            parser.error('Packaged native model/texture converters did not produce build output')
        if ET.parse(output / 'variant.cfg').getroot().findtext('Name') != 'variant':
            parser.error('Packaged native YAML converter failed')
        warm = subprocess.check_output(command, text=True)
        if 'no update required' not in warm:
            parser.error('Packaged native build cache was not reusable')
        print('Verified native build, sibling converter discovery and cache from ' + target + ' VSIX')


if __name__ == '__main__':
    main()
