"""Verify the Windows tool recipe without requiring a Windows compiler on this host."""
import importlib.util
import json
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
            with patch.object(build, 'run') as run, patch.object(build.subprocess, 'check_output', return_value=json.dumps({'tool': 'annomod', 'gameDataVersion': 2, 'fcVersion': 1, 'rdpVersion': 1, 'games': {'1800': {}, '117': {}}})) as probe:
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
                with self.assertRaisesRegex(RuntimeError, 'required archive/database and FC/RDP protocols'):
                    build.windows_native('annomod', source, source / 'external/annomod.exe')

    def test_rejects_archive_release_without_fc(self):
        with patch.object(build.subprocess, 'check_output', return_value=json.dumps({
                'tool': 'annomod', 'gameDataVersion': 2, 'games': {'1800': {}, '117': {}}})):
            with self.assertRaisesRegex(RuntimeError, 'FC/RDP protocols'):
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


if __name__ == '__main__':
    unittest.main()
