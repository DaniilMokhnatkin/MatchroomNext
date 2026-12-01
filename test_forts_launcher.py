import shutil
import tempfile
import unittest
from pathlib import Path

from forts_launcher import FortsRunning, watch_replay


class WatchReplayTests(unittest.TestCase):
    def setUp(self):
        folder = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, folder, True)
        self.game = folder / 'Forts'
        self.game.mkdir()
        self.executable = self.game / 'Forts.exe'
        self.executable.write_bytes(b'MZ')
        self.replay = folder / 'replays' / '45_Forts v1.39.0_Hillfort_20261201_183345_0_r56.fwr'
        self.replay.parent.mkdir()
        self.replay.write_bytes(b'replay')
        self.launched, self.closed = [], []

    def watch(self, running=False, **options):
        return watch_replay(self.replay, executable=self.executable, running=lambda refresh=False: running,
                            close=lambda: self.closed.append(True),
                            launch=lambda args, **kwargs: self.launched.append((args, kwargs)), **options)

    def test_forts_starts_straight_into_the_replay_from_its_own_folder(self):
        self.assertEqual(self.watch()['file'], self.replay.name)
        args, options = self.launched[0]
        self.assertEqual(args, [str(self.executable), str(self.replay.resolve())])
        self.assertEqual(options['cwd'], str(self.game))
        self.assertEqual((options['env']['SteamAppId'], options['env']['SteamGameId']), ('410900', '410900'))

    def test_open_game_is_only_restarted_on_request(self):
        with self.assertRaises(FortsRunning):
            self.watch(running=True)
        self.assertEqual((self.launched, self.closed), ([], []))
        self.watch(running=True, restart=True)
        self.assertEqual(len(self.closed), 1)
        self.assertEqual(len(self.launched), 1)

    def test_a_ranked_match_is_never_closed_for_a_replay(self):
        with self.assertRaisesRegex(RuntimeError, 'рейтинговый матч'):
            self.watch(running=True, restart=True, ranked_match=True)
        self.assertEqual((self.launched, self.closed), ([], []))

    def test_only_existing_replay_files_are_opened(self):
        self.replay.unlink()
        with self.assertRaises(ValueError):
            self.watch()
        other = self.replay.with_suffix('.exe')
        other.write_bytes(b'MZ')
        with self.assertRaises(ValueError):
            watch_replay(other, executable=self.executable, running=lambda refresh=False: False,
                         launch=lambda *a, **k: self.launched.append(a))
        self.assertEqual(self.launched, [])


if __name__ == '__main__':
    unittest.main()
