import json
import shutil
import tempfile
import unittest
from pathlib import Path


class MatchNoteTests(unittest.TestCase):
    def setUp(self):
        from match_history import History
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        self.history = History(Path(folder))
        self.addCleanup(self.history.close)
        record = {'match_id': 'm1', 'date': '20261201_100000', 'season': 45, 'players': []}
        with self.history.lock:
            self.history.db.execute('INSERT INTO matches VALUES (?,?,?)', ('m1', record['date'], json.dumps(record)))
            self.history.db.commit()

    def note_of(self, match_id):
        records = self.history.snapshot()['matches']
        return next(r for r in records if r['match_id'] == match_id).get('note')

    def test_note_is_saved_tidied_and_cleared(self):
        revision = self.history.revision
        self.assertEqual(self.history.set_note('m1', '  Rushed\n the   mines  '), 'Rushed the mines')
        self.assertGreater(self.history.revision, revision)
        self.assertEqual(self.note_of('m1'), 'Rushed the mines')
        self.assertEqual(len(self.history.set_note('m1', 'x' * 900)), self.history.NOTE_LIMIT)
        self.history.set_note('m1', '   ')
        self.assertIsNone(self.note_of('m1'))

    def test_unknown_match_and_bad_input_are_refused(self):
        with self.assertRaises(ValueError):
            self.history.set_note('missing', 'text')
        with self.assertRaises(ValueError):
            self.history.set_note('m1', 42)

    def test_player_notes_are_saved_and_cleared(self):
        player = '76561197960265730'
        self.assertEqual(self.history.set_player_note(player, ' Rushes   mortars '), 'Rushes mortars')
        self.assertEqual(self.history.snapshot()['player_notes'], {player: 'Rushes mortars'})
        self.history.set_player_note(player, '')
        self.assertEqual(self.history.snapshot()['player_notes'], {})
        with self.assertRaises(ValueError):
            self.history.set_player_note('123', 'text')

    def test_demo_history_keeps_notes_too(self):
        from demo import DemoHistory
        demo = DemoHistory()
        match_id = demo.records[0]['match_id']
        demo.set_note(match_id, 'Pyro again')
        self.assertEqual(demo.matches()[0]['note'], 'Pyro again')
        demo.set_note(match_id, '')
        self.assertNotIn('note', demo.matches()[0])


if __name__ == '__main__':
    unittest.main()
