"""Install versioned native tools; optionally build explicit local source checkouts."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / 'build/native-tools'
SOURCES = {
    'rdm4': ('https://github.com/jakobharder/rdm4.git', '7bf3fe772f6a9f3ace091e24666b58094bd5045d'),
    'annotex': ('https://github.com/jakobharder/annotex.git', '0b9798dde50a1c9bd3a7dc430eec451fb63c2b1b'),
    'annomod': ('https://github.com/jakobharder/anno-mod-loader.git', 'd27a858218e39c4cc9a9b902f45e64e3c8f59270'),
}

BUNDLE_VERSION = 'v3.2.1'

FLOAT_SOURCE = ('https://github.com/fastfloat/fast_float.git', '00c8c7b0d5c722d2212568d915a39ea73b08b973')

def run(args, cwd=None, log=None):
    if log:
        log.parent.mkdir(parents=True, exist_ok=True)
        with log.open('w') as output:
            result = subprocess.run(args, cwd=cwd, stdout=output, stderr=subprocess.STDOUT)
        if result.returncode:
            print('\n'.join(log.read_text().splitlines()[-35:]), file=sys.stderr)
            result.check_returncode()
    else:
        subprocess.run(args, cwd=cwd, check=True)


def checkout(name, location=None):
    repository, revision = location or SOURCES[name]
    folder = CACHE / 'sources' / (name + '-' + revision[:12])
    if not (folder / '.git').exists():
        folder.mkdir(parents=True, exist_ok=True)
        run(['git', 'init', '--quiet', str(folder)])
        run(['git', 'remote', 'add', 'origin', repository], cwd=folder)
        run(['git', 'fetch', '--quiet', '--depth', '1', 'origin', revision], cwd=folder)
        run(['git', 'checkout', '--quiet', '--detach', 'FETCH_HEAD'], cwd=folder)
    actual = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=folder, text=True).strip()
    if not actual.startswith(revision):
        raise RuntimeError(f'Unexpected source revision in {folder}: {actual}')
    return folder, actual


def worktree(name, source):
    folder = CACHE / 'work' / name
    if folder.exists():
        shutil.rmtree(folder)
    shutil.copytree(source, folder, ignore=shutil.ignore_patterns('.git', 'bin', 'obj', 'build', 'out', '.vs'))
    return folder


def native(name, source, destination):
    run(['git', 'submodule', 'update', '--init', '--depth', '1',
         'third_party/pugixml', 'third_party/spdlog', 'third_party/json'], cwd=source,
        log=CACHE / (name + '-dependencies.log'))
    args = [sys.executable, str(source / 'tools/build_annomod.py'), '--source', str(source),
            '--output', str(destination), '--build-dir', str(CACHE / 'work/annomod')]
    if sys.platform == 'darwin':
        float_source, _ = checkout('fast_float', FLOAT_SOURCE)
        args += ['--fast-float-include', str(float_source / 'include')]
    run(args, log=CACHE / (name + '-build.log'))
    validate_annomod(destination)


def validate_annomod(destination):
    capabilities = json.loads(subprocess.check_output([str(destination), '--capabilities'], text=True))
    if capabilities.get('tool') != 'annomod' or capabilities.get('fcVersion') != 1 or capabilities.get('rdpVersion') != 1 or capabilities.get('gameDataVersion') != 2 or capabilities.get('targetVersion', 0) < 1 or capabilities.get('buildVersion') != 1 or not {'1800', '117'} <= capabilities.get('games', {}).keys() or not {'patch', 'diff', 'show'} <= set(capabilities.get('games', {}).get('2070', {}).get('commands', [])):
        raise RuntimeError('annomod does not support the required native build, archive/database and FC/RDP protocols, including Anno 2070; install the current build-tools bundle or use --annomod-source ../anno-mod-loader')
    if capabilities.get('checkVersion') != 1 or 'check' not in capabilities.get('commands', []):
        raise RuntimeError('annomod does not support mod checks; install the current build-tools bundle')


def windows_native(name, source, destination):
    run(['git', 'submodule', 'update', '--init', '--depth', '1',
         'third_party/pugixml', 'third_party/spdlog', 'third_party/json'], cwd=source,
        log=CACHE / (name + '-dependencies.log'))
    run(['bazelisk', 'build', '//cmd/annomod:annomod', '-c', 'opt'], cwd=source,
        log=CACHE / (name + '-build.log'))
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source / 'bazel-bin/cmd/annomod' / (name + '.exe'), destination)
    validate_annomod(destination)


def texture(source, destination):
    folder = worktree('annotex', source)
    build_dir = CACHE / 'work/annotex-build'
    # A copied local checkout may contain its own CMake cache.
    if build_dir.exists():
        shutil.rmtree(build_dir)
    configure = ['cmake', '-S', str(folder), '-B', str(build_dir), '-DCMAKE_BUILD_TYPE=Release',
                 '-DBUILD_TESTING=OFF']
    if sys.platform == 'darwin':
        configure += ['-DCMAKE_OSX_DEPLOYMENT_TARGET=11.0']
    run(configure, log=CACHE / 'annotex-configure.log')
    run(['cmake', '--build', str(build_dir), '--config', 'Release', '--parallel', '2'],
        log=CACHE / 'annotex-build.log')
    built = build_dir / ('Release/annotex.exe' if sys.platform == 'win32' else 'annotex')
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(built, destination)


def model(source, destination, arch):
    target = {('darwin', 'arm64'): 'aarch64-apple-darwin',
              ('linux', 'x64'): 'x86_64-unknown-linux-gnu',
              ('win32', 'x64'): 'x86_64-pc-windows-msvc'}.get((sys.platform, arch))
    if target is None:
        raise RuntimeError(f'Unsupported rdm4 target: {sys.platform}-{arch}')
    build_dir = CACHE / 'work' / ('rdm4-' + target)
    run(['cargo', 'build', '--release', '--locked', '--target', target,
         '--target-dir', str(build_dir), '--bin', 'rdm4-bin'], cwd=source,
        log=CACHE / 'rdm4-build.log')
    built = build_dir / target / 'release' / ('rdm4-bin.exe' if sys.platform == 'win32' else 'rdm4-bin')
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(built, destination)
    version = subprocess.check_output([str(destination), '--version'], text=True).strip()
    if version != 'rdm4-bin 0.12.0-alpha.1-jakob1':
        raise RuntimeError(f'Unexpected rdm4 version: {version}')


def install_bundle(selected, arch, version=BUNDLE_VERSION, archive=None):
    """Use the shared installer, then map its flat layout into the VSIX layout."""
    platform_name = ('windows' if sys.platform == 'win32' else sys.platform) + '-' + arch
    installed = CACHE / 'bundles' / (version + '-' + platform_name)
    command = [sys.executable, str(ROOT / 'tools/fetch_build_tools.py'), '--version', version,
               '--output', str(installed), '--platform', platform_name]
    if archive:
        command += ['--archive', str(archive.resolve())]
    run(command)
    bundle = json.loads((installed / 'manifest.json').read_text())
    if 'annomod' in selected:
        validate_annomod(installed / bundle['tools']['annomod']['filename'])
    external = ROOT / 'external'
    manifest_path = external / 'native-tools.json'
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    manifest = {name: entry for name, entry in manifest.items() if name in SOURCES or name == 'texconv'}
    for name in selected:
        entry = bundle['tools'][name]
        destination = external / entry['filename'] if sys.platform == 'win32' else external / 'bin' / f'{sys.platform}-{arch}' / entry['filename']
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(installed / entry['filename'], destination)
        manifest[name] = {key: entry[key] for key in ('repository', 'revision', 'version', 'sourceModified', 'sourceOverride') if key in entry}
        manifest[name].update({'bundle_version': bundle['version'], 'bundle_platform': bundle['platform'],
            'files': {destination.relative_to(external).as_posix(): entry['sha256']}})
    shutil.copytree(installed / 'licenses', external / 'licenses', dirs_exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, indent=2) + '\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--only', choices=[*SOURCES, 'texconv'], nargs='+', help='Install selected tools only')
    parser.add_argument('--tools-version', default=BUNDLE_VERSION, help='Pinned annomod-tools release version')
    parser.add_argument('--tools-archive', type=Path, default=os.environ.get('ANNO_BUILD_TOOLS_ARCHIVE'), help='Local unpublished bundle, with adjacent .sha256 file')
    parser.add_argument('--rdm4-source', type=Path, help='Build a local rdm4 checkout instead of the pinned upstream revision')
    parser.add_argument('--annotex-source', type=Path, help='Build a local portable annotex checkout instead of the pinned release source')
    parser.add_argument('--annomod-source', type=Path, help='Build this local annomod checkout instead of the pinned release')
    args = parser.parse_args()
    if sys.platform not in ['darwin', 'linux', 'win32']:
        parser.error('Supported platforms: Windows, macOS and Linux')
    machine = platform.machine().lower()
    arch = {'arm64': 'arm64', 'aarch64': 'arm64', 'x86_64': 'x64', 'amd64': 'x64'}.get(machine)
    if arch is None:
        parser.error('Supported architectures: arm64 and x64')
    selected = args.only or (['annomod', 'annotex', 'rdm4'] if sys.platform == 'win32' else [*SOURCES, 'texconv'])
    if sys.platform == 'win32' and any(name not in ['annomod', 'annotex', 'rdm4'] for name in selected):
        parser.error('Windows converter binaries are supplied by npm run download')
    local = [name for name in selected if name in SOURCES and getattr(args, name + '_source', None)]
    packaged = [name for name in selected if name in SOURCES and name not in local]
    if packaged:
        install_bundle(packaged, arch, args.tools_version, args.tools_archive)
    needed = ['git'] if local else []
    if 'annotex' in local: needed.append('cmake')
    if 'rdm4' in local: needed.append('cargo')
    if 'annomod' in local: needed.append('bazelisk' if sys.platform == 'win32' else os.environ.get('CXX', 'c++'))
    for command in needed:
        if shutil.which(command) is None: parser.error(f'Missing build prerequisite: {command}')
    manifest_path = ROOT / 'external/native-tools.json'
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    manifest = {name: entry for name, entry in manifest.items() if name in SOURCES or name == 'texconv'}
    for name in local:
        if name == 'texconv':
            continue
        print(f'Building {name} for {sys.platform}-{arch}', flush=True)
        local_source = getattr(args, name + '_source', None)
        if local_source:
            source = local_source.resolve()
            revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=source, text=True).strip()
        else:
            source, revision = checkout(name)
        if name == 'annomod':
            destination = ROOT / 'external' / (name + '.exe') if sys.platform == 'win32' else ROOT / 'external/bin' / f'{sys.platform}-{arch}' / name
            if sys.platform == 'win32': windows_native(name, source, destination)
            else: native(name, source, destination)
            outputs = [destination]
            patches = ['Use pinned fast_float for macOS 11 compatibility'] if sys.platform == 'darwin' else []
        elif name == 'rdm4':
            destination = ROOT / 'external/rdm4-bin.exe' if sys.platform == 'win32' else ROOT / 'external/bin' / f'{sys.platform}-{arch}' / 'rdm4-bin'
            model(source, destination, arch)
            outputs = [destination]
            patches = []
        elif name == 'annotex':
            destination = ROOT / 'external/annotex.exe' if sys.platform == 'win32' else ROOT / 'external/bin' / f'{sys.platform}-{arch}' / 'annotex'
            texture(source, destination)
            outputs = [destination]
            patches = []
        for library in [source, source / 'third_party/pugixml', source / 'third_party/pugixml7', source / 'third_party/spdlog', source / 'third_party/json', source / 'third_party/libyaml']:
            if not library.exists(): continue
            for license in [*library.glob('LICENSE*'), *library.glob('COPYING*')]:
                if license.is_file():
                    target = ROOT / 'external/licenses' / name / library.name / license.name
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(license, target)
        if name == 'annomod' and sys.platform == 'darwin':
            float_root, _ = checkout('fast_float', FLOAT_SOURCE)
            for license in float_root.glob('LICENSE*'):
                if license.is_file():
                    target = ROOT / 'external/licenses/fast_float' / license.name
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(license, target)
        manifest[name] = {'repository': SOURCES[name][0], 'revision': revision, 'compatibility_changes': patches,
                          'recipe_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                          'files': {str(file.relative_to(ROOT / 'external')): hashlib.sha256(file.read_bytes()).hexdigest() for file in outputs}}
        if name == 'rdm4' and local_source:
            manifest[name]['local_source_files'] = {str(file.relative_to(source)): hashlib.sha256(file.read_bytes()).hexdigest()
                for file in sorted(source.rglob('*'))
                if file.is_file() and not {'.git', 'target', 'dist'} & set(file.relative_to(source).parts)
                and file.suffix in ['.rs', '.toml', '.lock']}
        if name == 'annotex' and local_source:
            manifest[name]['local_source_files'] = {str(file.relative_to(source)): hashlib.sha256(file.read_bytes()).hexdigest()
                for file in sorted(source.iterdir()) if file.suffix in ['.cpp', '.h', '.txt']}
        if local_source:
            manifest[name]['local_source'] = str(source)
            manifest[name]['local_cli_files'] = {str(file.relative_to(source)): hashlib.sha256(file.read_bytes()).hexdigest()
                for folder in (['src', 'rdm4lib/src', 'rdm_derive/src'] if name == 'rdm4' else ['annotex'] if name == 'annotex' else ['cmd/annomod', 'libs/annocodec', 'libs/annobuild', 'third_party/libyaml', 'libs/xmlops7', 'libs/xmlops8', 'libs/modloader'])
                for file in sorted((source / folder).rglob('*')) if file.is_file()}
        manifest_path.write_text(json.dumps(manifest, indent=2) + '\n')
    if 'texconv' in selected:
        run([sys.executable, str(ROOT / 'tools/fetch-texconv.py'), '--target', f'{sys.platform}-{arch}'])
    print('Native tools installed. Reload the extension to refresh available commands.')


if __name__ == '__main__':
    main()
