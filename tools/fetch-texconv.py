"""Install checksum-pinned standalone texconv for macOS ARM64 or Linux x64."""
import argparse
import hashlib
import json
from pathlib import Path
import platform
import sys
import tarfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
VERSION = 'v0.6.0'
REPOSITORY = 'https://github.com/matyalatte/Texconv-Custom-DLL'
RELEASES = {
    'darwin-arm64': ('macOS-arm64', '6211589389bcd00db65519e71b05943f8d1461e9293ce34f1e27dfeae25246d9'),
    'linux-x64': ('Linux-x64', '9746a60e26f0ef811659113688e3924aba2b8c43560b6e2d6a5af2512fb70469'),
}


def install(target, root=ROOT):
    if target not in RELEASES:
        raise ValueError(f'No portable texconv release pinned for {target}')
    suffix, checksum = RELEASES[target]
    filename = f'TexconvCustomDLL-{VERSION}-{suffix}.tar.xz'
    url = f'{REPOSITORY}/releases/download/{VERSION}/{filename}'
    archive = root / 'build/native-tools/downloads' / filename
    archive.parent.mkdir(parents=True, exist_ok=True)
    if not archive.exists():
        temporary = archive.with_suffix('.download')
        try:
            with urllib.request.urlopen(url, timeout=60) as response, temporary.open('wb') as output:
                while data := response.read(1024 * 1024):
                    output.write(data)
            temporary.replace(archive)
        finally:
            temporary.unlink(missing_ok=True)
    actual = hashlib.sha256(archive.read_bytes()).hexdigest()
    if actual != checksum:
        raise ValueError(f'SHA-256 mismatch for {archive}: expected {checksum}, got {actual}. Remove this cached archive and retry.')
    external = root / 'external'
    outputs = {
        'texconv': external / 'bin' / target / 'texconv',
        'LICENSE': external / 'licenses/texconv/LICENSE',
        'THIRD_PARTY_LICENSES.txt': external / 'licenses/texconv/THIRD_PARTY_LICENSES.txt',
    }
    # Read only these exact regular files; never extract paths or links from the archive.
    with tarfile.open(archive, 'r:xz') as release:
        contents = {}
        for name in outputs:
            member = release.getmember('TexconvCustomDLL/' + name)
            if not member.isfile():
                raise ValueError(f'Expected regular file in texconv archive: {name}')
            with release.extractfile(member) as source:
                contents[name] = source.read()
    for name, destination in outputs.items():
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(contents[name])
        destination.chmod(0o755 if name == 'texconv' else 0o644)
    manifest_path = external / 'native-tools.json'
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    manifest['texconv'] = {
        'repository': REPOSITORY, 'version': VERSION, 'target': target,
        'archive_url': url, 'archive_sha256': checksum,
        'files': {str(file.relative_to(external)): hashlib.sha256(file.read_bytes()).hexdigest()
                  for file in outputs.values()},
    }
    manifest_path.write_text(json.dumps(manifest, indent=2) + '\n')
    print(f'Installed texconv {VERSION} for {target}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    machine = {'arm64': 'arm64', 'aarch64': 'arm64', 'x86_64': 'x64', 'amd64': 'x64'}.get(platform.machine().lower())
    parser.add_argument('--target', choices=list(RELEASES), default=f'{sys.platform}-{machine}')
    args = parser.parse_args()
    try:
        install(args.target)
    except (ValueError, OSError, KeyError, tarfile.TarError) as error:
        parser.error(str(error))


if __name__ == '__main__':
    main()
