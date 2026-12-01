import shutil
import tempfile
import unittest
from pathlib import Path

from match_history import CommanderLog

REPLAY = '45_Forts v1.39.0_Hillfort_20261201_183345_0_r56.fwr'


class CommanderLogTests(unittest.TestCase):
    def setUp(self):
        folder = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, folder, True)
        self.path = folder / 'log.txt'

    def write(self, text, mode='wb'):
        with open(self.path, mode) as stream:
            stream.write(('﻿' if mode == 'wb' else '').encode('utf-16-le') + text.encode('utf-16-le'))

    def test_only_appended_lines_are_read_and_a_split_line_waits(self):
        self.write('Logged into Steam as Me (76561197960265901)\r\nTeam1 commander: commander-da-overclocker\r\n')
        reader = CommanderLog(self.path)
        self.assertFalse(reader.update())
        first = reader.offset
        self.write('Team2 commander: commander-ee-fire', 'ab')
        self.assertFalse(reader.update())
        self.assertEqual(reader.offset, first)  # the half-written line stays for the next read
        self.write('man\r\nReplay saved as replays/' + REPLAY + '\r\n', 'ab')
        self.assertTrue(reader.update())
        self.assertEqual(reader.matches[REPLAY.casefold()], {'1': 'commander-da-overclocker', '2': 'commander-ee-fireman'})
        self.assertFalse(reader.update())  # nothing new: nothing decoded

    def test_rewritten_log_is_read_from_the_start(self):
        self.write('Team1 commander: commander-a\r\nTeam2 commander: commander-b\r\nReplay saved as replays/' + REPLAY + '\r\n')
        reader = CommanderLog(self.path)
        reader.update()
        self.write('Team1 commander: commander-c\r\n')  # Forts started a new, shorter log
        reader.update()
        self.assertEqual(reader.chosen, {'1': 'commander-c'})
        self.assertEqual(reader.matches, {})


if __name__ == '__main__':
    unittest.main()
