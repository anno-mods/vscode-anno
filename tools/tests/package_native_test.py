"""Package only the current archive tools and the two remaining converters."""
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
        for file in ['external/bin/darwin-arm64/annokit',
                     'external/managed/FileDBReader/FileDBReader.dll', 'external/managed/AnnoFCConverter/AnnoFCConverter.dll']:
            target = root / file
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b'fixture')

    def test_current_tools_package_without_any_other_converter(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.fixture(root)
            with patch.object(package, 'ROOT', root), patch.object(package.sys, 'platform', 'darwin'), patch.object(package.sys, 'argv', ['package-native.py']), patch.object(package.platform, 'machine', return_value='arm64'), patch.object(package.subprocess, 'check_output', return_value=json.dumps({'tool': 'annokit', 'gameDataVersion': 2, 'games': {'1800': {}, '117': {}}})), patch.object(package.subprocess, 'run') as run, contextlib.redirect_stdout(io.StringIO()):
                package.main()
            self.assertEqual(run.call_count, 1)
            self.assertIn('darwin-arm64', run.call_args.args[0])
            ignore = (root / 'build/native-tools/package-darwin-arm64.ignore').read_text()
            self.assertIn('!external/bin/darwin-arm64/annokit\n', ignore)
            self.assertNotIn('!external/bin/darwin-arm64/**', ignore)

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
