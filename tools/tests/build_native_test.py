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
            built = source / 'bazel-bin/cmd/xmltest/xmltest117.exe'
            built.parent.mkdir(parents=True)
            built.write_bytes(b'fixture executable')
            destination = Path(temporary) / 'external/xmltest117.exe'
            with patch.object(build, 'run') as run, patch.object(build.subprocess, 'check_output', return_value=json.dumps({'gameDataVersion': 2})) as probe:
                build.windows_native('xmltest117', source, destination)
            self.assertEqual(destination.read_bytes(), built.read_bytes())
            self.assertEqual(run.call_args_list[1].args[0], ['bazel', 'build', '//cmd/xmltest:xmltest117', '-c', 'opt'])
            self.assertEqual(probe.call_args.args[0], [str(destination), '--capabilities'])

    def test_rejects_executables_without_archive_support(self):
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary)
            built = source / 'bazel-bin/cmd/xmltest/xmltest1800.exe'
            built.parent.mkdir(parents=True)
            built.write_bytes(b'outdated executable')
            with patch.object(build, 'run'), patch.object(build.subprocess, 'check_output', return_value=json.dumps({'gameDataVersion': 1})):
                with self.assertRaisesRegex(RuntimeError, 'required archive/database protocol'):
                    build.windows_native('xmltest1800', source, source / 'external/xmltest1800.exe')


if __name__ == '__main__':
    unittest.main()
