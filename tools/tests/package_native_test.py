"""Package only the current native tools without a managed runtime."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('package_native', Path(__file__).resolve().parents[1] / 'package-native.py')
package = importlib.util.module_from_spec(spec)
spec.loader.exec_module(package)


class PackageTools(unittest.TestCase):
    def fixture(self, root):
        (root / 'package.json').write_text(json.dumps({'version': '2.4.6'}))
        (root / '.vscodeignore').write_text('')
        for file in ['external/licenses/annomod/libyaml/LICENSE',
                     'external/bin/darwin-arm64/annomod',
                     'external/bin/darwin-arm64/annotex',
                     'external/bin/darwin-arm64/texconv',
                     'external/bin/darwin-arm64/rdm4-bin',
                     'external/bin/linux-x64/annomod',
                     'external/bin/linux-x64/annotex',
                     'external/bin/linux-x64/texconv',
                     'external/bin/linux-x64/rdm4-bin',
                     'external/licenses/rdm4/rdm4/LICENSE',
                     'external/licenses/texconv/LICENSE',
                     'external/licenses/texconv/THIRD_PARTY_LICENSES.txt']:
            target = root / file
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b'fixture')

    def test_requested_channel_packages_without_any_other_converter(self):
        for channel in ['prerelease', 'release']:
            with tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                self.fixture(root)
                with patch.object(package, 'ROOT', root), patch.object(package.sys, 'platform', 'darwin'), patch.object(package.sys, 'argv', (['package-native.py'] if channel == 'prerelease' else ['package-native.py', '--channel', 'release'])), patch.object(package.platform, 'machine', return_value='arm64'), patch.object(package.subprocess, 'check_output', side_effect=lambda args, **kwargs: 'rdm4-bin 0.12.0-alpha.1-jakob1' if args[-1] == '--version' else json.dumps({'tool': 'annomod', 'checkVersion': 1, 'commands': ['check'], 'gameDataVersion': 2, 'targetVersion': 1, 'fcVersion': 1, 'rdpVersion': 1, 'buildVersion': 1, 'games': {'1800': {}, '117': {}, '2070': {'commands': ['patch', 'diff', 'show']}}})), patch.object(package.subprocess, 'run') as run, contextlib.redirect_stdout(io.StringIO()):
                    package.main()
                self.assertEqual(run.call_count, 1)
                self.assertEqual('--pre-release' in run.call_args.args[0], channel == 'prerelease')
                self.assertIn('darwin-arm64', run.call_args.args[0])
                ignore = (root / 'build/native-tools/package-darwin-arm64.ignore').read_text()
                self.assertIn('!external/bin/darwin-arm64/annomod\n', ignore)
                self.assertNotIn('!external/bin/darwin-arm64/**', ignore)

    def test_rejects_tools_without_2070_live_analysis(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.fixture(root)
            capabilities = {'tool': 'annomod', 'checkVersion': 1, 'commands': ['check'], 'gameDataVersion': 2, 'targetVersion': 1,
                            'fcVersion': 1, 'rdpVersion': 1, 'buildVersion': 1,
                            'games': {'1800': {}, '117': {}, '2070': {'commands': ['diff', 'show']}}}
            with patch.object(package, 'ROOT', root), patch.object(package.sys, 'platform', 'darwin'), patch.object(package.sys, 'argv', ['package-native.py']), patch.object(package.platform, 'machine', return_value='arm64'), patch.object(package.subprocess, 'check_output', return_value=json.dumps(capabilities)), patch.object(package.subprocess, 'run') as run, contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit):
                    package.main()
            run.assert_not_called()

    def test_rejects_packages_without_mod_check_support(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.fixture(root)
            capabilities = {'tool': 'annomod', 'gameDataVersion': 2, 'targetVersion': 1,
                            'fcVersion': 1, 'rdpVersion': 1, 'buildVersion': 1,
                            'games': {'1800': {}, '117': {}, '2070': {'commands': ['patch', 'diff', 'show']}}}
            with patch.object(package, 'ROOT', root), patch.object(package.sys, 'platform', 'darwin'), patch.object(package.sys, 'argv', ['package-native.py']), patch.object(package.platform, 'machine', return_value='arm64'), patch.object(package.subprocess, 'check_output', return_value=json.dumps(capabilities)), patch.object(package.subprocess, 'run') as run, contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit):
                    package.main()
            run.assert_not_called()

    def test_windows_uses_explicit_target_and_only_windows_tools(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.fixture(root)
            for file in ['external/annomod.exe', 'external/annotex.exe', 'external/texconv.exe', 'external/rdm4-bin.exe']:
                target = root / file
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(b'fixture')
            with patch.object(package, 'ROOT', root), patch.object(package.sys, 'platform', 'win32'), patch.object(package.sys, 'argv', ['package-native.py', '--target', 'win32-x64']), patch.object(package.platform, 'machine', return_value='AMD64'), patch.object(package.subprocess, 'check_output', side_effect=lambda args, **kwargs: 'rdm4-bin 0.12.0-alpha.1-jakob1' if args[-1] == '--version' else json.dumps({'tool': 'annomod', 'checkVersion': 1, 'commands': ['check'], 'gameDataVersion': 2, 'targetVersion': 1, 'fcVersion': 1, 'rdpVersion': 1, 'buildVersion': 1, 'games': {'1800': {}, '117': {}, '2070': {'commands': ['patch', 'diff', 'show']}}})), patch.object(package.subprocess, 'run') as run, contextlib.redirect_stdout(io.StringIO()):
                package.main()
            args = run.call_args.args[0]
            self.assertEqual(args[args.index('--target') + 1], 'win32-x64')
            ignore = (root / 'build/native-tools/package-win32-x64.ignore').read_text()
            self.assertIn('external/bin/**', ignore)
            self.assertIn('external/managed/**', ignore)
            self.assertIn('!external/annomod.exe', ignore)
            self.assertIn('!external/rdm4-bin.exe', ignore)
            self.assertNotIn('!external/rdm4-bin-plant.exe', ignore)

    def test_linux_selects_only_linux_binaries(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.fixture(root)
            with patch.object(package, 'ROOT', root), patch.object(package.sys, 'platform', 'linux'), patch.object(package.sys, 'argv', ['package-native.py', '--target', 'linux-x64']), patch.object(package.platform, 'machine', return_value='x86_64'), patch.object(package.subprocess, 'check_output', side_effect=lambda args, **kwargs: 'rdm4-bin 0.12.0-alpha.1-jakob1' if args[-1] == '--version' else json.dumps({'tool': 'annomod', 'checkVersion': 1, 'commands': ['check'], 'gameDataVersion': 2, 'targetVersion': 1, 'fcVersion': 1, 'rdpVersion': 1, 'buildVersion': 1, 'games': {'1800': {}, '117': {}, '2070': {'commands': ['patch', 'diff', 'show']}}})), patch.object(package.subprocess, 'run'), contextlib.redirect_stdout(io.StringIO()):
                package.main()
            ignore = (root / 'build/native-tools/package-linux-x64.ignore').read_text()
            self.assertIn('!external/bin/linux-x64/texconv\n', ignore)
            self.assertIn('!external/bin/linux-x64/annotex\n', ignore)
            self.assertIn('!external/bin/linux-x64/rdm4-bin\n', ignore)
            self.assertNotIn('!external/bin/linux-x64/rdm4-bin-plant\n', ignore)
            self.assertNotIn('!external/bin/darwin-arm64/', ignore)
            self.assertIn('external/*.exe', ignore)

    def test_missing_texture_encoder_cannot_be_packaged(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.fixture(root)
            (root / 'external/bin/darwin-arm64/annotex').unlink()
            with patch.object(package, 'ROOT', root), patch.object(package.sys, 'platform', 'darwin'), patch.object(package.sys, 'argv', ['package-native.py']), patch.object(package.platform, 'machine', return_value='arm64'), patch.object(package.subprocess, 'run') as run, contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit):
                    package.main()
            run.assert_not_called()

    def test_missing_decoder_or_license_cannot_be_packaged(self):
        for missing in ['external/licenses/annomod/libyaml/LICENSE', 'external/bin/darwin-arm64/rdm4-bin', 'external/licenses/rdm4/rdm4/LICENSE', 'external/bin/darwin-arm64/texconv', 'external/licenses/texconv/THIRD_PARTY_LICENSES.txt']:
            with self.subTest(missing=missing), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                self.fixture(root)
                (root / missing).unlink()
                with patch.object(package, 'ROOT', root), patch.object(package.sys, 'platform', 'darwin'), patch.object(package.sys, 'argv', ['package-native.py']), patch.object(package.platform, 'machine', return_value='arm64'), patch.object(package.subprocess, 'run') as run, contextlib.redirect_stderr(io.StringIO()):
                    with self.assertRaises(SystemExit):
                        package.main()
                run.assert_not_called()

    def test_rejects_old_model_converter_before_packaging(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.fixture(root)
            capabilities = json.dumps({'tool': 'annomod', 'checkVersion': 1, 'commands': ['check'], 'gameDataVersion': 2, 'targetVersion': 1, 'fcVersion': 1, 'rdpVersion': 1, 'buildVersion': 1, 'games': {'1800': {}, '117': {}, '2070': {'commands': ['patch', 'diff', 'show']}}})
            with patch.object(package, 'ROOT', root), patch.object(package.sys, 'platform', 'darwin'), patch.object(package.sys, 'argv', ['package-native.py']), patch.object(package.platform, 'machine', return_value='arm64'), patch.object(package.subprocess, 'check_output', side_effect=[capabilities, 'rdm4-bin 0.6.0-alpha.1']), patch.object(package.subprocess, 'run') as run, contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit):
                    package.main()
            run.assert_not_called()

    def test_old_annomod_without_rdp_cannot_be_packaged(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.fixture(root)
            capabilities = json.dumps({'tool': 'annomod', 'checkVersion': 1, 'commands': ['check'], 'gameDataVersion': 2, 'targetVersion': 1, 'fcVersion': 1, 'games': {'1800': {}, '117': {}, '2070': {'commands': ['patch', 'diff', 'show']}}})
            with patch.object(package, 'ROOT', root), patch.object(package.sys, 'platform', 'darwin'), patch.object(package.sys, 'argv', ['package-native.py']), patch.object(package.platform, 'machine', return_value='arm64'), patch.object(package.subprocess, 'check_output', return_value=capabilities), patch.object(package.subprocess, 'run') as run, contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit):
                    package.main()
            run.assert_not_called()

    def test_annomod_without_archive_targets_cannot_be_packaged(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.fixture(root)
            capabilities = json.dumps({'tool': 'annomod', 'checkVersion': 1, 'commands': ['check'], 'gameDataVersion': 2, 'fcVersion': 1,
                                       'rdpVersion': 1, 'buildVersion': 1, 'games': {'1800': {}, '117': {}, '2070': {'commands': ['patch', 'diff', 'show']}}})
            with patch.object(package, 'ROOT', root), patch.object(package.sys, 'platform', 'darwin'), patch.object(package.sys, 'argv', ['package-native.py']), patch.object(package.platform, 'machine', return_value='arm64'), patch.object(package.subprocess, 'check_output', return_value=capabilities), patch.object(package.subprocess, 'run') as run, contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit):
                    package.main()
            run.assert_not_called()

    def test_cannot_relabel_host_binaries_for_another_platform(self):
        with patch.object(package.sys, 'platform', 'darwin'), patch.object(package.sys, 'argv', ['package-native.py', '--target', 'win32-x64']), patch.object(package.platform, 'machine', return_value='arm64'), patch.object(package.subprocess, 'run') as run, contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit):
                package.main()
            run.assert_not_called()

    def test_old_tools_cannot_be_packaged(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.fixture(root)
            with patch.object(package, 'ROOT', root), patch.object(package.sys, 'platform', 'darwin'), patch.object(package.sys, 'argv', ['package-native.py']), patch.object(package.platform, 'machine', return_value='arm64'), patch.object(package.subprocess, 'check_output', return_value=json.dumps({'gameDataVersion': 1})), patch.object(package.subprocess, 'run') as run, contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as failure:
                    package.main()
            self.assertEqual(failure.exception.code, 2)
            run.assert_not_called()


if __name__ == '__main__':
    unittest.main()
