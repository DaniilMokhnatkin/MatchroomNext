import os
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

from replay_files import file_played_at_ns, folder_replays, ready_for_analysis


class ReplayFileTests(unittest.TestCase):
    def test_folder_listing_is_shared_and_sees_new_replays_at_once(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'a.fwr').write_bytes(b'x' * 10)
            (root / 'B.FWR').write_bytes(b'x' * 20)
            (root / 'notes.txt').write_text('-')
            (root / 'dir.fwr').mkdir()
            first = folder_replays(root)
            self.assertEqual(sorted((path.name, stat.st_size) for path, stat in first), [('B.FWR', 20), ('a.fwr', 10)])
            # Another watcher asking right away gets the same listing, not a new pass.
            self.assertIs(folder_replays(root), first)
            # A replay added a moment later is seen at once: the folder itself changed.
            (root / 'c.fwr').write_bytes(b'x' * 30)
            os.utime(root, ns=(0, root.stat().st_mtime_ns + 1_000_000))
            self.assertIn('c.fwr', [path.name for path, _ in folder_replays(root)])
            with self.assertRaises(OSError):
                folder_replays(root / 'missing')

    def test_closed_replay_is_ready_after_two_seconds(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'match.fwr'
            path.write_bytes(b'x' * 64)
            stat = path.stat()
            self.assertFalse(ready_for_analysis(path, stat, stat.st_mtime + 1))
            self.assertTrue(ready_for_analysis(path, stat, stat.st_mtime + 3))

    @unittest.skipUnless(os.name == 'nt', 'Windows sharing modes')
    def test_paused_writer_is_not_a_finished_replay(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'match.fwr'
            path.write_bytes(b'x' * 64)
            with path.open('ab') as writer:
                stat = path.stat()
                self.assertFalse(ready_for_analysis(path, stat, stat.st_mtime + 300))
                writer.write(b'next block')
            self.assertTrue(ready_for_analysis(path, path.stat(), path.stat().st_mtime + 3))

    def test_probe_allows_readers_and_releases_its_handle(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'match.fwr'
            path.write_bytes(b'x' * 64)
            with path.open('rb'):
                stat = path.stat()
                self.assertTrue(ready_for_analysis(path, stat, stat.st_mtime + 3))
            with path.open('ab') as writer:
                writer.write(b'more')

    def test_live_recording_uses_actual_time_despite_a_shifted_filename(self):
        path = Path('Forts v1.39.0_Map_20261110_140000.fwr')
        created = datetime(2026, 11, 10, 18).timestamp()
        ended = created + 20 * 60
        stat = SimpleNamespace(st_ctime=created, st_mtime=ended, st_mtime_ns=int(ended * 1e9))
        self.assertEqual(file_played_at_ns(path, stat), stat.st_mtime_ns)

    def test_copying_an_old_replay_does_not_make_it_the_latest_match(self):
        path = Path('Forts v1.39.0_Map_20261101_140000.fwr')
        copied = datetime(2026, 11, 10, 18).timestamp()
        stat = SimpleNamespace(st_ctime=copied, st_mtime=copied, st_mtime_ns=int(copied * 1e9))
        expected = int(datetime(2026, 11, 1, 14).timestamp() * 1e9)
        self.assertEqual(file_played_at_ns(path, stat), expected)
