"""Build pinned annokit and portable .NET converters for macOS/Linux."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / 'build/native-tools'
SOURCES = {
    'annokit': ('https://github.com/jakobharder/anno-mod-loader.git', '70957a288828ce46793d1d5e6ce565074d9916e0'),
    'FileDBReader': ('https://github.com/jakobharder/FileDBReader.git', 'b11ebfeff308711bc0cff032d7d89be54d87399d'),
    'AnnoFCConverter': ('https://github.com/taubenangriff/AnnoFCConverter.git', '58226f3358186c509c3c4ffaa4e73f5ad22a077a'),
}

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
    shutil.copytree(source, folder, ignore=shutil.ignore_patterns('.git', 'bin', 'obj'))
    return folder


def native(name, source, destination):
    run(['git', 'submodule', 'update', '--init', '--depth', '1',
         'third_party/pugixml', 'third_party/spdlog', 'third_party/json'], cwd=source,
        log=CACHE / (name + '-dependencies.log'))
    args = [sys.executable, str(source / 'tools/build_annokit.py'), '--source', str(source),
            '--output', str(destination), '--build-dir', str(CACHE / 'work/annokit')]
    if sys.platform == 'darwin':
        float_source, _ = checkout('fast_float', FLOAT_SOURCE)
        args += ['--fast-float-include', str(float_source / 'include')]
    run(args, log=CACHE / (name + '-build.log'))
    validate_annokit(destination)


def validate_annokit(destination):
    capabilities = json.loads(subprocess.check_output([str(destination), '--capabilities'], text=True))
    if capabilities.get('tool') != 'annokit' or capabilities.get('gameDataVersion') != 2 or not {'1800', '117'} <= capabilities.get('games', {}).keys():
        raise RuntimeError('annokit does not support the required archive/database protocol and games')


def windows_native(name, source, destination):
    run(['git', 'submodule', 'update', '--init', '--depth', '1',
         'third_party/pugixml', 'third_party/spdlog', 'third_party/json'], cwd=source,
        log=CACHE / (name + '-dependencies.log'))
    run(['bazel', 'build', '//cmd/annokit:annokit', '-c', 'opt'], cwd=source,
        log=CACHE / (name + '-build.log'))
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source / 'bazel-bin/cmd/annokit' / (name + '.exe'), destination)
    validate_annokit(destination)


def managed(name, source, destination):
    folder = worktree(name, source)
    if name == 'AnnoFCConverter':
        project = folder / 'portable.csproj'
        project.write_text('''<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>
<OutputType>Exe</OutputType><TargetFramework>net10.0</TargetFramework>
<AssemblyName>AnnoFCConverter</AssemblyName><EnableDefaultCompileItems>false</EnableDefaultCompileItems>
</PropertyGroup><ItemGroup><Compile Include="AnnoFCConverter/FCConverter.cs" /></ItemGroup></Project>''')
    else:
        project = folder / 'FileDBReader.csproj'
        projects = [project]
        projects.append(folder / 'FileDBSerializer/FileDBSerializer/FileDBSerializer.csproj')
        for file in projects:
            tree = ET.parse(file)
            root = tree.getroot()
            for node in root.iter('TargetFramework'):
                node.text = 'net10.0'
            for node in root.iter('PlatformTarget'):
                node.text = 'AnyCPU'
            for node in root.iter('PackageReference'):
                if node.get('Include') == 'SharpZipLib':
                    node.set('Version', '1.4.2')
            tree.write(file, encoding='unicode')
    entry = folder / ({'AnnoFCConverter': 'AnnoFCConverter/FCConverter.cs',
                       'FileDBReader': 'CommandLineHandler.cs'}[name])
    code = entry.read_text(encoding='utf-8-sig')
    code, count = re.subn(r'(static void Main\(string\[\] args\)\s*\{)',
        r'\1\nSystem.Globalization.CultureInfo.CurrentCulture = System.Globalization.CultureInfo.InvariantCulture;\nSystem.Globalization.CultureInfo.DefaultThreadCurrentCulture = System.Globalization.CultureInfo.InvariantCulture;', code, count=1)
    if count != 1: raise RuntimeError('Unexpected managed entry point')
    entry.write_text(code)
    run(['dotnet', 'publish', str(project), '-c', 'Release', '--self-contained', 'false',
         '-p:UseAppHost=false', '-p:GeneratePackageOnBuild=false', '-p:NoWarn=SYSLIB0011',
         '-p:IncludeSourceRevisionInInformationalVersion=false',
         '-o', str(destination)], log=CACHE / (name + '-build.log'))
    # .NET project files copy some unrelated development fixtures; only ship runtime files.
    for child in destination.iterdir():
        if child.is_dir() and child.name != 'FileFormats':
            shutil.rmtree(child)
        elif child.is_file() and child.suffix not in ['.dll', '.json']:
            child.unlink()
    if name == 'FileDBReader':
        formats = folder / 'FileFormats'
        if formats.exists():
            shutil.copytree(formats, destination / 'FileFormats', dirs_exist_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--only', choices=list(SOURCES), nargs='+', help='Build selected tools only')
    parser.add_argument('--annokit-source', type=Path, help='Build this local annokit checkout instead of the pinned release')
    args = parser.parse_args()
    if sys.platform not in ['darwin', 'linux', 'win32']:
        parser.error('Supported platforms: Windows, macOS and Linux')
    machine = platform.machine().lower()
    arch = {'arm64': 'arm64', 'aarch64': 'arm64', 'x86_64': 'x64', 'amd64': 'x64'}.get(machine)
    if arch is None:
        parser.error('Supported architectures: arm64 and x64')
    os.environ.setdefault('DOTNET_CLI_HOME', str(CACHE / 'dotnet-home'))
    os.environ.setdefault('NUGET_PACKAGES', str(CACHE / 'nuget'))
    selected = args.only or (['annokit'] if sys.platform == 'win32' else list(SOURCES))
    if sys.platform == 'win32' and any(name != 'annokit' for name in selected):
        parser.error('Windows converter binaries are supplied by npm run download')
    needed = ['git']
    if any(name == 'annokit' for name in selected): needed.append('bazel' if sys.platform == 'win32' else os.environ.get('CXX', 'c++'))
    if any(name != 'annokit' for name in selected): needed.append('dotnet')
    for command in needed:
        if shutil.which(command) is None: parser.error(f'Missing build prerequisite: {command}')
    manifest_path = ROOT / 'external/native-tools.json'
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    manifest = {name: entry for name, entry in manifest.items() if name in SOURCES}
    for name in selected:
        print(f'Building {name} for {sys.platform}-{arch}', flush=True)
        local_source = getattr(args, name + '_source', None)
        if local_source:
            source = local_source.resolve()
            revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=source, text=True).strip()
        else:
            source, revision = checkout(name)
        if name == 'annokit':
            destination = ROOT / 'external' / (name + '.exe') if sys.platform == 'win32' else ROOT / 'external/bin' / f'{sys.platform}-{arch}' / name
            if sys.platform == 'win32': windows_native(name, source, destination)
            else: native(name, source, destination)
            outputs = [destination]
            patches = ['Use pinned fast_float for macOS 11 compatibility'] if sys.platform == 'darwin' else []
        else:
            destination = ROOT / 'external/managed' / name
            managed(name, source, destination)
            outputs = [file for file in destination.rglob('*') if file.is_file()]
            patches = ['Target .NET 10 / AnyCPU', 'No apphost', 'Portable output paths', 'Invariant numeric culture']
            if name == 'FileDBReader':
                patches += ['SharpZipLib 1.4.2', 'Allow obsolete IFormatter interface for custom serializer']
        for library in [source, source / 'third_party/pugixml', source / 'third_party/pugixml7', source / 'third_party/spdlog', source / 'third_party/json']:
            if not library.exists(): continue
            for license in [*library.glob('LICENSE*'), *library.glob('COPYING*')]:
                if license.is_file():
                    target = ROOT / 'external/licenses' / name / library.name / license.name
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(license, target)
        if name == 'annokit' and sys.platform == 'darwin':
            float_root, _ = checkout('fast_float', FLOAT_SOURCE)
            for license in float_root.glob('LICENSE*'):
                if license.is_file():
                    target = ROOT / 'external/licenses/fast_float' / license.name
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(license, target)
        manifest[name] = {'repository': SOURCES[name][0], 'revision': revision, 'compatibility_changes': patches,
                          'recipe_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                          'files': {str(file.relative_to(ROOT / 'external')): hashlib.sha256(file.read_bytes()).hexdigest() for file in outputs}}
        if local_source:
            manifest[name]['local_source'] = str(source)
            manifest[name]['local_cli_files'] = {str(file.relative_to(source)): hashlib.sha256(file.read_bytes()).hexdigest()
                for folder in ['cmd/annokit', 'libs/xmlops7', 'libs/xmlops8', 'libs/modloader']
                for file in sorted((source / folder).rglob('*')) if file.is_file()}
        manifest_path.write_text(json.dumps(manifest, indent=2) + '\n')
    print('Native tools built. Reload the extension to refresh available commands.')


if __name__ == '__main__':
    main()
