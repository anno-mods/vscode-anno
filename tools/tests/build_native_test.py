"""Verify the Windows tool recipe without requiring a Windows compiler on this host."""
import importlib.util
import json
import contextlib
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('build_native', Path(__file__).resolve().parents[1] / 'build-native.py')
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)


class WindowsToolBuild(unittest.TestCase):
    def test_builds_the_game_target_and_validates_the_copied_executable(self):
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary) / 'source'
            built = source / 'bazel-bin/cmd/annomod/annomod.exe'
            built.parent.mkdir(parents=True)
            built.write_bytes(b'fixture executable')
            destination = Path(temporary) / 'external/annomod.exe'
            with patch.object(build, 'run') as run, patch.object(build.subprocess, 'check_output', return_value=json.dumps({'tool': 'annomod', 'checkVersion': 1, 'commands': ['check'], 'gameDataVersion': 2, 'targetVersion': 1, 'fcVersion': 1, 'rdpVersion': 1, 'buildVersion': 1, 'games': {'1800': {}, '117': {}, '2070': {'commands': ['patch', 'diff', 'show']}}})) as probe:
                build.windows_native('annomod', source, destination)
            self.assertEqual(destination.read_bytes(), built.read_bytes())
            self.assertEqual(run.call_args_list[1].args[0], ['bazelisk', 'build', '//cmd/annomod:annomod', '-c', 'opt'])
            self.assertEqual(probe.call_args.args[0], [str(destination), '--capabilities'])

    def test_rejects_executables_without_archive_support(self):
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary)
            built = source / 'bazel-bin/cmd/annomod/annomod.exe'
            built.parent.mkdir(parents=True)
            built.write_bytes(b'outdated executable')
            with patch.object(build, 'run'), patch.object(build.subprocess, 'check_output', return_value=json.dumps({'gameDataVersion': 1})):
                with self.assertRaisesRegex(RuntimeError, 'required native build, archive/database and FC/RDP protocols'):
                    build.windows_native('annomod', source, source / 'external/annomod.exe')

    def test_rejects_archive_release_without_fc(self):
        with patch.object(build.subprocess, 'check_output', return_value=json.dumps({
                'tool': 'annomod', 'checkVersion': 1, 'commands': ['check'], 'gameDataVersion': 2, 'targetVersion': 1, 'games': {'1800': {}, '117': {}, '2070': {'commands': ['patch', 'diff', 'show']}}})):
            with self.assertRaisesRegex(RuntimeError, 'FC/RDP protocols'):
                build.validate_annomod(Path('annomod'))

    def test_rejects_executables_without_2070_live_analysis(self):
        for commands in [[], ['diff', 'show']]:
            capabilities = {'tool': 'annomod', 'checkVersion': 1, 'commands': ['check'], 'gameDataVersion': 2, 'targetVersion': 1,
                            'fcVersion': 1, 'rdpVersion': 1, 'buildVersion': 1,
                            'games': {'1800': {}, '117': {}, '2070': {'commands': commands}}}
            with self.subTest(commands=commands), patch.object(build.subprocess, 'check_output', return_value=json.dumps(capabilities)):
                with self.assertRaisesRegex(RuntimeError, 'Anno 2070'):
                    build.validate_annomod(Path('annomod'))

    def test_rejects_executables_without_archive_target_support(self):
        capabilities = {'tool': 'annomod', 'checkVersion': 1, 'commands': ['check'], 'gameDataVersion': 2, 'fcVersion': 1,
                        'rdpVersion': 1, 'buildVersion': 1, 'games': {'1800': {}, '117': {}, '2070': {'commands': ['patch', 'diff', 'show']}}}
        with patch.object(build.subprocess, 'check_output', return_value=json.dumps(capabilities)):
            with self.assertRaisesRegex(RuntimeError, 'required native build'):
                build.validate_annomod(Path('annomod'))


    def test_rejects_build_tools_without_mod_checks(self):
        capabilities = {'tool': 'annomod', 'gameDataVersion': 2, 'targetVersion': 1,
                        'fcVersion': 1, 'rdpVersion': 1, 'buildVersion': 1,
                        'games': {'1800': {}, '117': {}, '2070': {'commands': ['patch', 'diff', 'show']}}}
        with patch.object(build.subprocess, 'check_output', return_value=json.dumps(capabilities)):
            with self.assertRaisesRegex(RuntimeError, 'mod checks'):
                build.validate_annomod(Path('annomod'))


class ModelToolBuild(unittest.TestCase):
    def test_builds_and_copies_one_version_checked_tool_for_each_platform(self):
        targets = [('darwin', 'arm64', 'aarch64-apple-darwin'),
                   ('linux', 'x64', 'x86_64-unknown-linux-gnu'),
                   ('win32', 'x64', 'x86_64-pc-windows-msvc')]
        for platform, arch, target in targets:
            with self.subTest(target=target), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                built = root / 'work' / ('rdm4-' + target) / target / 'release' / ('rdm4-bin.exe' if platform == 'win32' else 'rdm4-bin')
                built.parent.mkdir(parents=True)
                built.write_bytes(b'new rdm4')
                built.chmod(0o755)
                destination = root / 'external' / built.name
                with patch.object(build, 'CACHE', root), patch.object(build.sys, 'platform', platform), patch.object(build, 'run') as run, patch.object(build.subprocess, 'check_output', return_value='rdm4-bin 0.12.0-alpha.1-jakob1'):
                    build.model(root / 'source', destination, arch)
                self.assertEqual(destination.read_bytes(), b'new rdm4')
                args = run.call_args.args[0]
                self.assertIn('--locked', args)
                self.assertEqual(args[args.index('--target') + 1], target)
                self.assertEqual(args[-2:], ['--bin', 'rdm4-bin'])

    def test_rejects_an_outdated_model_tool(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            built = root / 'work/rdm4-aarch64-apple-darwin/aarch64-apple-darwin/release/rdm4-bin'
            built.parent.mkdir(parents=True)
            built.write_bytes(b'old rdm4')
            with patch.object(build, 'CACHE', root), patch.object(build.sys, 'platform', 'darwin'), patch.object(build, 'run'), patch.object(build.subprocess, 'check_output', return_value='rdm4-bin 0.6.0-alpha.1'):
                with self.assertRaisesRegex(RuntimeError, 'Unexpected rdm4 version'):
                    build.model(root, root / 'output/rdm4-bin', 'arm64')


class BundleInstallation(unittest.TestCase):
    def test_default_install_does_not_require_a_compiler_or_source_checkout(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            with patch.object(build, 'ROOT', root), patch.object(build.sys, 'platform', 'linux'), patch.object(build.platform, 'machine', return_value='x86_64'), patch.object(build.sys, 'argv', ['build-native.py']), patch.object(build.shutil, 'which', return_value=None), patch.object(build, 'install_bundle') as install, patch.object(build, 'run') as run, contextlib.redirect_stdout(io.StringIO()):
                build.main()
            install.assert_called_once_with(['rdm4', 'annotex', 'annomod'], 'x64', build.BUNDLE_VERSION, None)
            self.assertEqual(run.call_args.args[0][1:], [str(root / 'tools/fetch-texconv.py'), '--target', 'linux-x64'])

    def test_maps_verified_bundle_into_each_extension_platform_layout(self):
        for system, arch, platform_name in [('win32', 'x64', 'windows-x64'), ('linux', 'x64', 'linux-x64'), ('darwin', 'arm64', 'darwin-arm64')]:
            with self.subTest(platform=platform_name), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                cache = root / 'build/native-tools'
                installed = cache / 'bundles' / (build.BUNDLE_VERSION + '-' + platform_name)
                tools = {}
                for name in ['annomod', 'rdm4', 'annotex']:
                    filename = ('rdm4-bin' if name == 'rdm4' else name) + ('.exe' if system == 'win32' else '')
                    path = installed / filename
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(name.encode())
                    tools[name] = {'filename': filename, 'repository': 'https://example.com/' + name, 'revision': 'a' * 40, 'version': '3.0.0-alpha.1', 'sha256': 'hash-' + name, 'sourceModified': True, 'sourceOverride': name == 'annomod'}
                    license = installed / 'licenses' / name / 'LICENSE'
                    license.parent.mkdir(parents=True)
                    license.write_text('license')
                (installed / 'manifest.json').write_text(json.dumps({'version': '3.0.0-alpha.1', 'platform': platform_name, 'tools': tools}))
                local_archive = root / 'local.zip'
                with patch.object(build, 'ROOT', root), patch.object(build, 'CACHE', cache), patch.object(build.sys, 'platform', system), patch.object(build, 'run') as run, patch.object(build, 'validate_annomod') as validate:
                    build.install_bundle(['annomod', 'rdm4', 'annotex'], arch, archive=local_archive)
                args = run.call_args.args[0]
                self.assertEqual(args[args.index('--archive') + 1], str(local_archive.resolve()))
                self.assertEqual(args[args.index('--platform') + 1], platform_name)
                manifest = json.loads((root / 'external/native-tools.json').read_text())
                for name, info in tools.items():
                    relative = info['filename'] if system == 'win32' else f'bin/{system}-{arch}/' + info['filename']
                    self.assertEqual((root / 'external' / relative).read_bytes(), name.encode())
                    self.assertEqual(manifest[name]['files'], {relative: 'hash-' + name})
                    self.assertEqual(manifest[name]['bundle_version'], '3.0.0-alpha.1')
                    self.assertIs(manifest[name]['sourceModified'], True)
                    self.assertEqual(manifest[name]['sourceOverride'], name == 'annomod')
                    self.assertTrue((root / 'external/licenses' / name / 'LICENSE').is_file())
                self.assertEqual(validate.call_count, 1)

    def test_download_failure_preserves_existing_tools_without_source_fallback(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            binary = root / 'external/bin/darwin-arm64/annomod'
            binary.parent.mkdir(parents=True)
            binary.write_bytes(b'existing')
            with patch.object(build, 'ROOT', root), patch.object(build, 'CACHE', root / 'cache'), patch.object(build.sys, 'platform', 'darwin'), patch.object(build, 'run', side_effect=RuntimeError('unpublished release')), patch.object(build, 'checkout') as checkout:
                with self.assertRaisesRegex(RuntimeError, 'unpublished release'):
                    build.install_bundle(['annomod'], 'arm64')
            self.assertEqual(binary.read_bytes(), b'existing')
            checkout.assert_not_called()

    def test_native_build_protocol_is_required(self):
        with patch.object(build.subprocess, 'check_output', return_value=json.dumps({'tool': 'annomod', 'checkVersion': 1, 'commands': ['check'], 'gameDataVersion': 2, 'targetVersion': 1, 'fcVersion': 1, 'rdpVersion': 1, 'games': {'1800': {}, '117': {}, '2070': {'commands': ['patch', 'diff', 'show']}}})):
            with self.assertRaisesRegex(RuntimeError, 'native build'):
                build.validate_annomod(Path('annomod'))


if __name__ == '__main__':
    unittest.main()
