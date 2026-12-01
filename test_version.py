import re
import unittest

import version


class VersionTests(unittest.TestCase):
    def test_every_part_of_the_release_uses_one_version(self):
        import build_exe
        import desktop_app
        import update_service
        self.assertEqual(build_exe.VERSION, 'v' + version.VERSION)
        self.assertIn(build_exe.VERSION, build_exe.NAME)
        self.assertEqual(desktop_app.APP_VERSION, 'next-' + version.VERSION)
        # The updater compares the running version with release tags in this form.
        self.assertEqual(update_service.version(desktop_app.APP_VERSION.removeprefix('next-')),
                         update_service.version(build_exe.VERSION))
        self.assertRegex(version.FILE_VERSION, r'^\d+\.\d+\.\d+\.\d+$')

    def test_changelog_has_no_release_newer_than_the_code(self):
        from pathlib import Path
        text = Path(__file__).with_name('CHANGELOG.md').read_text(encoding='utf-8')
        released = [tuple(int(x) for x in m.groups()) for m in re.finditer(r'^## v(\d+)\.(\d+)(?:\.(\d+))?', text, re.M)
                    if all(g is not None for g in m.groups())]
        current = tuple(int(x) for x in version.VERSION.split('.'))
        self.assertTrue(all(release <= current for release in released), released[:3])


if __name__ == '__main__':
    unittest.main()
