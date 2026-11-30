"""Validate the complete platform VSIX set before release or Marketplace publishing."""
import argparse
import json
from pathlib import Path
import xml.etree.ElementTree as ET
from zipfile import BadZipFile, ZipFile

ROOT = Path(__file__).resolve().parents[1]
TARGETS = {'win32-x64', 'darwin-arm64', 'linux-x64'}
NAMESPACE = {'v': 'http://schemas.microsoft.com/developer/vsx-schema/2011'}


def validate_packages(directory, manifest, channel='prerelease'):
    files = sorted(directory.glob('*.vsix'))
    if len(files) != len(TARGETS):
        raise ValueError(f'Expected exactly {len(TARGETS)} VSIX packages, found {len(files)}')
    seen = set()
    for file in files:
        with ZipFile(file) as package:
            identity = json.loads(package.read('extension/package.json'))
            for field in ['publisher', 'name', 'version']:
                if identity.get(field) != manifest[field]:
                    raise ValueError(f'{file.name}: package.json {field} must be {manifest[field]}')
            xml = ET.fromstring(package.read('extension.vsixmanifest'))
            metadata = xml.find('v:Metadata', NAMESPACE)
            if metadata is None:
                raise ValueError(f'{file.name}: missing VSIX metadata')
            vsix_identity = metadata.find('v:Identity', NAMESPACE)
            if vsix_identity is None:
                raise ValueError(f'{file.name}: missing VSIX identity')
            for field, key in [('Publisher', 'publisher'), ('Id', 'name'), ('Version', 'version')]:
                if vsix_identity.get(field) != manifest[key]:
                    raise ValueError(f'{file.name}: VSIX {field} must be {manifest[key]}')
            target = vsix_identity.get('TargetPlatform')
            if target not in TARGETS or target in seen:
                raise ValueError(f'{file.name}: unsupported, missing or duplicate target {target!r}')
            if file.name != f'{manifest["name"]}-{manifest["version"]}-{target}.vsix':
                raise ValueError(f'{file.name}: filename must include the extension name, version and target')
            properties = metadata.findall('v:Properties/v:Property', NAMESPACE)
            prerelease = any(p.get('Id') == 'Microsoft.VisualStudio.Code.PreRelease' and
                             p.get('Value', '').lower() == 'true' for p in properties)
            if prerelease != (channel == 'prerelease'):
                expected = 'a pre-release' if channel == 'prerelease' else 'a stable release'
                raise ValueError(f'{file.name}: must be packaged as {expected}')
            if any(name.startswith(('extension/external/FileDBReader/', 'extension/external/managed/',
                                    'extension/external/licenses/FileDBReader/')) for name in package.namelist()):
                raise ValueError(f'{file.name}: retired managed converters must not be packaged')
            binary = ('extension/external/annomod.exe' if target == 'win32-x64' else
                      f'extension/external/bin/{target}/annomod')
            if binary not in package.namelist():
                raise ValueError(f'{file.name}: missing {target} annomod executable')
            for tool in ['annotex', 'texconv', 'rdm4-bin']:
                texture = (f'extension/external/{tool}.exe' if target == 'win32-x64' else
                           f'extension/external/bin/{target}/{tool}')
                if texture not in package.namelist():
                    raise ValueError(f'{file.name}: missing {target} {tool} executable')
            model_tools = [name for name in package.namelist() if Path(name).name in ['rdm4-bin', 'rdm4-bin.exe']]
            if len(model_tools) != 1:
                raise ValueError(f'{file.name}: expected exactly one rdm4 executable')
            if any('rdm4-bin-plant' in name for name in package.namelist()):
                raise ValueError(f'{file.name}: retired rdm4-bin-plant must not be packaged')
            if not any(name.startswith('extension/external/licenses/rdm4/') and '/LICENSE' in name for name in package.namelist()):
                raise ValueError(f'{file.name}: missing rdm4 license')
            if target != 'win32-x64':
                for license in ['LICENSE', 'THIRD_PARTY_LICENSES.txt']:
                    if f'extension/external/licenses/texconv/{license}' not in package.namelist():
                        raise ValueError(f'{file.name}: missing texconv {license}')
            seen.add(target)
    if seen != TARGETS:
        raise ValueError(f'Missing VSIX targets: {sorted(TARGETS - seen)}')
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('--channel', choices=['prerelease', 'release'], default='prerelease')
    args = parser.parse_args()
    try:
        manifest = json.loads((ROOT / 'package.json').read_text())
        files = validate_packages(args.directory, manifest, args.channel)
    except (OSError, ValueError, KeyError, ET.ParseError, BadZipFile) as error:
        parser.error(str(error))
    print(f'Validated {manifest["publisher"]}.{manifest["name"]} {manifest["version"]}:')
    for file in files:
        print(f'  {file.name}')


if __name__ == '__main__':
    main()
