"""Build pinned native XML tools and portable .NET converters for macOS/Linux."""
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
    'xmltest117': ('https://github.com/jakobharder/anno-mod-loader.git', '38766035ce124f53598b9091f4437f48407c732b'),
    'xmltest1800': ('https://github.com/jakobharder/anno-mod-loader.git', 'c6bd496b19c7f135658e1419535c46ab5212b3b7'),
    'FileDBReader': ('https://github.com/jakobharder/FileDBReader.git', 'b11ebfeff308711bc0cff032d7d89be54d87399d'),
    'AnnoFCConverter': ('https://github.com/taubenangriff/AnnoFCConverter.git', '58226f3358186c509c3c4ffaa4e73f5ad22a077a'),
    'RdaConsole': ('https://github.com/anno-mods/RdaConsole.git', '97ec11e98394bf1a4ee2c478b91271e6e066731b'),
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
    float_source, _ = checkout('fast_float', FLOAT_SOURCE)
    main = CACHE / 'work' / name / 'main.cc'
    main.parent.mkdir(parents=True, exist_ok=True)
    # This unused legacy include otherwise requires installing all of Abseil.
    main.write_text((source / 'cmd/xmltest/src/main.cc').read_text().replace('#include "absl/strings/str_cat.h"', ''))
    includes = ['cmd/xmltest/src', 'libs/xml-operations/include', 'libs/xml-operations/src', 'third_party/pugixml/src',
                'third_party/spdlog/include', 'third_party/json/single_include']
    sources = [main, *sorted((source / 'cmd/xmltest/src').glob('*.cc')),
               *sorted((source / 'libs/xml-operations/src').glob('*.cc')),
               source / 'third_party/pugixml/src/pugixml.cpp']
    sources = [file for file in sources if file == main or file != source / 'cmd/xmltest/src/main.cc']
    # libc++ only exposes floating-point from_chars starting with macOS 26.
    # fast_float preserves from_chars semantics on older supported macOS releases.
    reader = source / 'libs/xml-operations/src/xml_filedb_reader.cc'
    portable_reader = main.parent / 'xml_filedb_reader.cc'
    original = 'std::from_chars(value.data(), value.data() + value.size(), *reinterpret_cast<float*>(buffer.data()));'
    code = reader.read_text()
    if code.count(original) != 1:
        raise RuntimeError('Unexpected FileDB float parser source')
    portable_reader.write_text('#include "fast_float/fast_float.h"\n' + code.replace(original, original.replace('std::', 'fast_float::', 1)))
    sources = [portable_reader if file == reader else file for file in sources]
    operations = source / 'libs/xml-operations/src/xml_operations.cc'
    portable_operations = main.parent / 'xml_operations.cc'
    code = operations.read_text()
    include_path = 'const auto file = GetXmlPropString(node, "File");'
    if code.count(include_path) != 1:
        raise RuntimeError('Unexpected Include path parser source')
    replacement = r'''auto file = GetXmlPropString(node, "File");
                std::replace(file.begin(), file.end(), '\\', '/');'''
    if name == 'xmltest117':
        timing = 'const bool log_times_group = log_times_group && remaining_repeats == max_repeat_;'
        if code.count(timing) != 1: raise RuntimeError('Unexpected group timing source')
        code = code.replace(timing, 'const bool log_times_group = log_times && remaining_repeats == max_repeat_;')
    portable_operations.write_text('#include <algorithm>\n' + code.replace(include_path, replacement))
    sources = [portable_operations if file == operations else file for file in sources]
    flags = ['-mmacosx-version-min=11.0'] if sys.platform == 'darwin' else ['-static-libstdc++', '-static-libgcc']
    destination.parent.mkdir(parents=True, exist_ok=True)
    run([os.environ.get('CXX', 'c++'), '-std=c++17', '-O2', '-pthread', *flags,
         *['-I' + str(source / file) for file in includes], '-I' + str(float_source / 'include'), *map(str, sources), *(['-lz'] if (source / 'cmd/xmltest/src/rda.cc').exists() else []), '-o', str(destination)],
        log=CACHE / (name + '-build.log'))
    run([str(destination), '--version'])


def managed(name, source, destination):
    folder = worktree(name, source)
    if name == 'AnnoFCConverter':
        project = folder / 'portable.csproj'
        project.write_text('''<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>
<OutputType>Exe</OutputType><TargetFramework>net10.0</TargetFramework>
<AssemblyName>AnnoFCConverter</AssemblyName><EnableDefaultCompileItems>false</EnableDefaultCompileItems>
</PropertyGroup><ItemGroup><Compile Include="AnnoFCConverter/FCConverter.cs" /></ItemGroup></Project>''')
    else:
        project = folder / ('FileDBReader.csproj' if name == 'FileDBReader' else 'RdaConsole/RdaConsole.csproj')
        projects = [project]
        if name == 'FileDBReader':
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
        if name == 'RdaConsole':
            tree = ET.parse(project)
            group = ET.SubElement(tree.getroot(), 'ItemGroup')
            reference = ET.SubElement(group, 'Reference', Include='ICSharpCode.SharpZipLib')
            ET.SubElement(reference, 'HintPath').text = 'lib/ICSharpCode.SharpZipLib.dll'
            tree.write(project, encoding='unicode')
            file = folder / 'RdaConsole/RdaUnpacker.cs'
            code = file.read_text(encoding='utf-8-sig')
            code = code.replace('!regex.IsMatch(f.FileName)', "!regex.IsMatch(f.FileName.Replace('\\\\', '/'))")
            code = code.replace('RDAExplorer.RDAFileExtension.ExtractAll(files, Path);', '''var root = System.IO.Path.GetFullPath(Path) + System.IO.Path.DirectorySeparatorChar;
            foreach (var file in files) {
                var destination = System.IO.Path.GetFullPath(System.IO.Path.Combine(root, file.FileName.Replace('\\\\', '/')));
                if (!destination.StartsWith(root, StringComparison.Ordinal)) throw new IOException("Archive path escapes output directory");
                Directory.CreateDirectory(System.IO.Path.GetDirectoryName(destination)!);
                file.Extract(destination);
                if ((ulong)new FileInfo(destination).Length != file.UncompressedSize) throw new IOException("Extracted size mismatch");
            }
            Console.WriteLine($"Extracted {files.Count} files");''')
            file.write_text(code)
    entry = folder / ({'AnnoFCConverter': 'AnnoFCConverter/FCConverter.cs',
                       'FileDBReader': 'CommandLineHandler.cs', 'RdaConsole': 'RdaConsole/Program.cs'}[name])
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
    parser.add_argument('--xmltest117-source', type=Path, help='Build this local 117 checkout instead of the pinned release')
    parser.add_argument('--xmltest1800-source', type=Path, help='Build this local 1800 checkout instead of the pinned release')
    args = parser.parse_args()
    if sys.platform not in ['darwin', 'linux']:
        parser.error('Windows uses npm run download')
    machine = platform.machine().lower()
    arch = {'arm64': 'arm64', 'aarch64': 'arm64', 'x86_64': 'x64', 'amd64': 'x64'}.get(machine)
    if arch is None:
        parser.error('Supported architectures: arm64 and x64')
    os.environ.setdefault('DOTNET_CLI_HOME', str(CACHE / 'dotnet-home'))
    os.environ.setdefault('NUGET_PACKAGES', str(CACHE / 'nuget'))
    selected = args.only or list(SOURCES)
    needed = ['git']
    if any(name.startswith('xmltest') for name in selected): needed.append(os.environ.get('CXX', 'c++'))
    if any(not name.startswith('xmltest') for name in selected): needed.append('dotnet')
    for command in needed:
        if shutil.which(command) is None: parser.error(f'Missing build prerequisite: {command}')
    manifest_path = ROOT / 'external/native-tools.json'
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    for name in selected:
        print(f'Building {name} for {sys.platform}-{arch}', flush=True)
        local_source = getattr(args, name + '_source', None)
        if local_source:
            source = local_source.resolve()
            revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=source, text=True).strip()
        else:
            source, revision = checkout(name)
        if name.startswith('xmltest'):
            destination = ROOT / 'external/bin' / f'{sys.platform}-{arch}' / name
            native(name, source, destination)
            outputs = [destination]
            patches = ['Use fast_float v6.1.6 for portable float parsing', 'Normalize Include path separators']
            if name == 'xmltest1800': patches.append('Remove unused Abseil include')
            else: patches.append('Fix self-referencing group timing flag')
        else:
            destination = ROOT / 'external/managed' / name
            managed(name, source, destination)
            outputs = [file for file in destination.rglob('*') if file.is_file()]
            patches = ['Target .NET 10 / AnyCPU', 'No apphost', 'Portable output paths', 'Invariant numeric culture']
            if name == 'FileDBReader':
                patches += ['SharpZipLib 1.4.2', 'Allow obsolete IFormatter interface for custom serializer']
        for library in [source, source / 'third_party/pugixml', source / 'third_party/spdlog', source / 'third_party/json']:
            if not library.exists(): continue
            for license in [*library.glob('LICENSE*'), *library.glob('COPYING*')]:
                if license.is_file():
                    target = ROOT / 'external/licenses' / name / library.name / license.name
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(license, target)
        if name.startswith('xmltest'):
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
                for file in sorted((source / 'cmd/xmltest/src').glob('*')) if file.is_file()}
        manifest_path.write_text(json.dumps(manifest, indent=2) + '\n')
    print('Native tools built. Reload the extension to refresh available commands.')


if __name__ == '__main__':
    main()
