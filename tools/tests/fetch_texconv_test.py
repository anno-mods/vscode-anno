"""Pin verification, safe installation and license/provenance checks for texconv."""
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('fetch_texconv', Path(__file__).resolve().parents[1] / 'fetch-texconv.py')
fetch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fetch)


class FetchTexconv(unittest.TestCase):
    def archive(self, root, suffix, link=False):
        archive = root / 'build/native-tools/downloads' / f'TexconvCustomDLL-{fetch.VERSION}-{suffix}.tar.xz'
        archive.parent.mkdir(parents=True)
        with tarfile.open(archive, 'w:xz') as release:
            for name in ['texconv', 'LICENSE', 'THIRD_PARTY_LICENSES.txt', 'libtexconv.so', '../../escape']:
                data = name.encode()
                member = tarfile.TarInfo('TexconvCustomDLL/' + name)
                member.size = len(data)
                if link and name == 'texconv':
                    member.type = tarfile.SYMTYPE
                    member.linkname = '/untrusted'
                release.addfile(member, io.BytesIO(data))
        return hashlib.sha256(archive.read_bytes()).hexdigest()

    def test_installs_only_matching_cli_and_licenses_with_provenance(self):
        for target, (suffix, _) in fetch.RELEASES.items():
            with self.subTest(target=target), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                checksum = self.archive(root, suffix)
                external = root / 'external'
                external.mkdir()
                (external / 'native-tools.json').write_text('{"annotex": {"revision": "keep"}}')
                with patch.dict(fetch.RELEASES, {target: (suffix, checksum)}), patch.object(fetch.urllib.request, 'urlopen') as network:
                    fetch.install(target, root)
                network.assert_not_called()
                binary = external / 'bin' / target / 'texconv'
                self.assertEqual(binary.read_bytes(), b'texconv')
                if os.name != 'nt':
                    self.assertTrue(binary.stat().st_mode & 0o111)
                self.assertEqual((external / 'licenses/texconv/THIRD_PARTY_LICENSES.txt').read_bytes(), b'THIRD_PARTY_LICENSES.txt')
                self.assertFalse(list(external.rglob('*.so')))
                self.assertFalse((root / 'escape').exists())
                manifest = json.loads((external / 'native-tools.json').read_text())
                self.assertEqual(manifest['annotex']['revision'], 'keep')
                self.assertEqual(manifest['texconv']['archive_sha256'], checksum)
                self.assertEqual(manifest['texconv']['target'], target)
                self.assertEqual(len(manifest['texconv']['files']), 3)

    def test_bad_checksum_does_not_install_anything(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.archive(root, 'Linux-x64')
            with self.assertRaisesRegex(ValueError, 'SHA-256 mismatch'):
                fetch.install('linux-x64', root)
            self.assertFalse((root / 'external').exists())

    def test_archive_symlink_is_rejected_before_installation(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            checksum = self.archive(root, 'Linux-x64', link=True)
            with patch.dict(fetch.RELEASES, {'linux-x64': ('Linux-x64', checksum)}):
                with self.assertRaisesRegex(ValueError, 'regular file'):
                    fetch.install('linux-x64', root)
            self.assertFalse((root / 'external').exists())

    def test_unsupported_platform_has_no_download(self):
        with patch.object(fetch.urllib.request, 'urlopen') as network:
            with self.assertRaisesRegex(ValueError, 'No portable texconv'):
                fetch.install('linux-arm64')
            network.assert_not_called()


if __name__ == '__main__':
    unittest.main()
