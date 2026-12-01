import io
from urllib.error import HTTPError
import json
import unittest
from pathlib import Path
from unittest.mock import patch
import update_service as u

class UpdateTests(unittest.TestCase):
    def response(self, release):
        class Response(io.BytesIO):
            pass
        return Response(json.dumps(release).encode())
    def release(self, tag='v0.10'):
        return {'tag_name': tag, 'assets': [{'name': f'Matchroom.Next.{tag}.exe', 'size': 2048,
            'digest': 'sha256:' + 'a'*64,
            'browser_download_url': f'https://github.com/{u.REPOSITORY}/releases/download/{tag}/Matchroom.Next.{tag}.exe'}]}
    def test_newer_and_equal(self):
        with patch.object(u, 'urlopen', return_value=self.response(self.release())):
            self.assertTrue(u.check('next-0.9')['available'])
        with patch.object(u, 'urlopen', return_value=self.response(self.release())):
            self.assertFalse(u.check('next-0.10')['available'])
    def test_untrusted_or_missing_checksum_rejected(self):
        for change in ({'digest': None}, {'browser_download_url': 'https://example.com/update.exe'}):
            release = self.release(); release['assets'][0].update(change)
            with patch.object(u, 'urlopen', return_value=self.response(release)):
                with self.assertRaises((ValueError, TypeError)): u.check('next-0.9')
    def test_rate_limit_fallback(self):
        class Page(io.BytesIO):
            def geturl(self):
                return 'https://github.com/' + u.REPOSITORY + '/releases/tag/v0.10'
        denied = HTTPError(u.API, 403, 'limited', {}, None)
        with patch.object(u, 'urlopen', side_effect=[denied, Page(b''), io.BytesIO(b'a'*64)]):
            result = u.check('next-0.9')
        self.assertTrue(result['available'])
        self.assertEqual(result['digest'], 'a'*64)
        self.assertIsNone(result['size'])
        self.assertTrue(result['url'].endswith('/v0.10/Matchroom.Next.v0.10.exe'))
    def test_bad_version(self):
        with self.assertRaises(ValueError): u.version('v0.9-evil')

    def install_fixture(self, payload):
        import hashlib, os, shutil, tempfile
        from pathlib import Path
        folder = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, folder, True)
        exe = folder / 'Matchroom Next.exe'
        exe.write_bytes(b'old')
        (folder / 'Matchroom Next.exe.update').write_bytes(b'stale')
        release = {'available': True, 'version': 'v0.15.0', 'url': 'https://example.invalid/x.exe',
                   'digest': hashlib.sha256(payload).hexdigest(), 'size': len(payload)}
        return folder, exe, release

    @unittest.skipUnless(__import__('os').name == 'nt', 'Windows updater')
    def test_install_verifies_the_downloaded_file_and_hands_it_to_the_shell(self):
        payload = b'M' * 4096
        folder, exe, release = self.install_fixture(payload)
        handed = []
        with patch.object(u, 'check', return_value=release), patch.object(u, 'urlopen', return_value=io.BytesIO(payload)):
            version = u.install('next-0.14.3', str(exe), 1234, lambda staged, digest: handed.append((staged, digest)))
        self.assertEqual(version, 'v0.15.0')
        staged = [p for p in folder.iterdir() if p.name.endswith('.update')]
        self.assertEqual(len(staged), 1)
        self.assertNotEqual(staged[0].name, 'Matchroom Next.exe.update')  # the stale attempt was removed
        self.assertEqual(staged[0].read_bytes(), payload)
        # The shell gets the verified file and its digest; no PowerShell is started any more.
        self.assertEqual([(Path(a).resolve(), b) for a, b in handed], [(staged[0].resolve(), release['digest'])])

    @unittest.skipUnless(__import__('os').name == 'nt', 'Windows updater')
    def test_second_install_while_one_runs_is_refused(self):
        folder, exe, release = self.install_fixture(b'M' * 4096)
        handed = []
        with u._install_lock:
            with patch.object(u, 'check', return_value=release):
                with self.assertRaisesRegex(ValueError, 'already'):
                    u.install('next-0.14.3', str(exe), 1234, lambda *a: handed.append(a))
        self.assertEqual(handed, [])
        self.assertEqual((folder / 'Matchroom Next.exe.update').read_bytes(), b'stale')

    @unittest.skipUnless(__import__('os').name == 'nt', 'Windows updater')
    def test_corrupt_download_is_removed_and_not_installed(self):
        folder, exe, release = self.install_fixture(b'M' * 4096)
        handed = []
        with patch.object(u, 'check', return_value=release), patch.object(u, 'urlopen', return_value=io.BytesIO(b'X' * 4096)):
            with self.assertRaisesRegex(ValueError, 'checksum'):
                u.install('next-0.14.3', str(exe), 1234, lambda *a: handed.append(a))
        self.assertEqual(handed, [])
        self.assertEqual([p for p in folder.iterdir() if p.name.endswith('.update')], [])

    def test_install_needs_the_shell(self):
        with self.assertRaises(ValueError):
            u.install('next-0.14.3', 'Matchroom.exe', 1234, None)

if __name__ == '__main__': unittest.main()
