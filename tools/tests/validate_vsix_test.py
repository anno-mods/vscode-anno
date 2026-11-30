"""Release preflight must reject incomplete or inconsistent Marketplace packages."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from zipfile import ZipFile

spec = importlib.util.spec_from_file_location('validate_vsix', Path(__file__).resolve().parents[1] / 'validate-vsix.py')
validator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(validator)
MANIFEST = {'publisher': 'JakobHarder', 'name': 'anno-modding-tools', 'version': '2.4.6'}


class ValidateVsix(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        for target in validator.TARGETS:
            self.write(target)

    def write(self, target, identity=None, xml_identity=None, prerelease='true', filename=None):
        identity = {**MANIFEST, **(identity or {})}
        attributes = {'Publisher': MANIFEST['publisher'], 'Id': MANIFEST['name'],
                      'Version': MANIFEST['version'], 'TargetPlatform': target, **(xml_identity or {})}
        xml_attributes = ' '.join(f'{k}="{v}"' for k, v in attributes.items())
        filename = filename or f'anno-modding-tools-2.4.6-{target}.vsix'
        channel_property = '' if prerelease is None else f'<Property Id="Microsoft.VisualStudio.Code.PreRelease" Value="{prerelease}"/>'
        with ZipFile(self.root / filename, 'w') as package:
            package.writestr('extension/package.json', json.dumps(identity))
            package.writestr('extension.vsixmanifest', f'''<PackageManifest xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
<Metadata><Identity {xml_attributes}/><Properties>
{channel_property}
</Properties></Metadata></PackageManifest>''')
            binary = ('extension/external/annomod.exe' if target == 'win32-x64' else
                      f'extension/external/bin/{target}/annomod')
            package.writestr(binary, b'fixture executable')
            for tool in ['annotex', 'texconv', 'rdm4-bin']:
                texture = (f'extension/external/{tool}.exe' if target == 'win32-x64' else
                           f'extension/external/bin/{target}/{tool}')
                package.writestr(texture, b'fixture texture tool')
            package.writestr('extension/external/licenses/rdm4/rdm4/LICENSE', b'MIT')
            if target != 'win32-x64':
                for license in ['LICENSE', 'THIRD_PARTY_LICENSES.txt']:
                    package.writestr(f'extension/external/licenses/texconv/{license}', b'license')

    def test_accepts_three_platforms_with_one_identity_and_version(self):
        self.assertEqual(len(validator.validate_packages(self.root, MANIFEST)), 3)

    def test_accepts_stable_packages_with_absent_or_false_prerelease_flags(self):
        for flag in [None, 'false']:
            with self.subTest(flag=flag):
                for target in validator.TARGETS:
                    self.write(target, prerelease=flag)
                self.assertEqual(len(validator.validate_packages(self.root, MANIFEST, 'release')), 3)

    def test_stable_release_rejects_even_one_prerelease_package(self):
        for target in validator.TARGETS:
            self.write(target, prerelease=None)
        self.write('linux-x64')
        with self.assertRaisesRegex(ValueError, 'stable release'):
            validator.validate_packages(self.root, MANIFEST, 'release')

    def test_rejects_missing_platform_and_extra_package(self):
        file = self.root / 'anno-modding-tools-2.4.6-linux-x64.vsix'
        file.unlink()
        with self.assertRaisesRegex(ValueError, 'exactly 3'):
            validator.validate_packages(self.root, MANIFEST)
        self.write('linux-x64')
        self.write('darwin-x64')
        with self.assertRaisesRegex(ValueError, 'exactly 3'):
            validator.validate_packages(self.root, MANIFEST)

    def test_rejects_different_extension_id_or_version(self):
        for field, value in [('publisher', 'AnotherPublisher'), ('name', 'other-extension'), ('version', '2.4.7')]:
            with self.subTest(field=field):
                self.write('linux-x64', identity={field: value})
                with self.assertRaisesRegex(ValueError, 'package.json ' + field):
                    validator.validate_packages(self.root, MANIFEST)

    def test_rejects_mismatching_vsix_identity(self):
        for field in ['Publisher', 'Id', 'Version']:
            with self.subTest(field=field):
                self.write('linux-x64', xml_identity={field: 'different'})
                with self.assertRaisesRegex(ValueError, 'VSIX ' + field):
                    validator.validate_packages(self.root, MANIFEST)

    def test_rejects_universal_duplicate_and_unsupported_targets(self):
        for target in ['', 'win32-x64', 'darwin-x64']:
            with self.subTest(target=target):
                self.write('linux-x64', xml_identity={'TargetPlatform': target})
                with self.assertRaisesRegex(ValueError, 'target'):
                    validator.validate_packages(self.root, MANIFEST)

    def test_rejects_mixed_release_channels(self):
        self.write('linux-x64', prerelease='false')
        with self.assertRaisesRegex(ValueError, 'pre-release'):
            validator.validate_packages(self.root, MANIFEST)

    def test_rejects_missing_native_executable(self):
        file = self.root / 'anno-modding-tools-2.4.6-linux-x64.vsix'
        with ZipFile(file) as package:
            content = {name: package.read(name) for name in package.namelist() if not name.endswith('/annomod')}
        with ZipFile(file, 'w') as package:
            for name, value in content.items():
                package.writestr(name, value)
        with self.assertRaisesRegex(ValueError, 'missing linux-x64 annomod'):
            validator.validate_packages(self.root, MANIFEST)

    def test_rejects_missing_decoder_and_third_party_notices(self):
        for missing in ['extension/external/bin/linux-x64/texconv',
                        'extension/external/licenses/texconv/THIRD_PARTY_LICENSES.txt']:
            with self.subTest(missing=missing):
                self.write('linux-x64')
                file = self.root / 'anno-modding-tools-2.4.6-linux-x64.vsix'
                with ZipFile(file) as package:
                    content = {name: package.read(name) for name in package.namelist() if name != missing}
                with ZipFile(file, 'w') as package:
                    for name, value in content.items():
                        package.writestr(name, value)
                with self.assertRaisesRegex(ValueError, 'missing .*texconv'):
                    validator.validate_packages(self.root, MANIFEST)

    def test_rejects_missing_unified_model_tool_or_license(self):
        for missing in ['extension/external/bin/linux-x64/rdm4-bin',
                        'extension/external/licenses/rdm4/rdm4/LICENSE']:
            with self.subTest(missing=missing):
                self.write('linux-x64')
                file = self.root / 'anno-modding-tools-2.4.6-linux-x64.vsix'
                with ZipFile(file) as package:
                    content = {name: package.read(name) for name in package.namelist() if name != missing}
                with ZipFile(file, 'w') as package:
                    for name, value in content.items():
                        package.writestr(name, value)
                with self.assertRaisesRegex(ValueError, 'missing .*rdm4'):
                    validator.validate_packages(self.root, MANIFEST)

    def test_rejects_a_second_foreign_model_binary(self):
        file = self.root / 'anno-modding-tools-2.4.6-linux-x64.vsix'
        with ZipFile(file, 'a') as package:
            package.writestr('extension/external/bin/darwin-arm64/rdm4-bin', b'wrong platform')
        with self.assertRaisesRegex(ValueError, 'exactly one rdm4 executable'):
            validator.validate_packages(self.root, MANIFEST)

    def test_rejects_retired_plant_converter(self):
        file = self.root / 'anno-modding-tools-2.4.6-linux-x64.vsix'
        with ZipFile(file, 'a') as package:
            package.writestr('extension/external/bin/linux-x64/rdm4-bin-plant', b'obsolete')
        with self.assertRaisesRegex(ValueError, 'retired rdm4-bin-plant'):
            validator.validate_packages(self.root, MANIFEST)


if __name__ == '__main__':
    unittest.main()
