"""Score changes of ranked games from leaderboard states (synthetic data only).

Forts books the stake as a loss when a ranked game starts and turns it into a
win with 32 points back if the game is won. Next may look at the board before
the stake, after it, or not at all during a game; every case must give the same
score change, or none, never another game's.
"""
import shutil
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from match_history import History
from test_replay_compatibility import replay_fixture

OWNER, OPPONENT = str(0x0110000100000001), str(0x0110000100000002)
SEASON = 44


class Board:
    """The owner's leaderboard entry as the game updates it."""

    def __init__(self, score, wins, losses, last_match, provisional=True):
        self.score, self.wins, self.losses, self.last_match = score, wins, losses, int(last_match)
        # False: a game that would only upload the result at the end.
        self.provisional = provisional
        self.stake = 0

    def book_stake(self, stake, at):
        self.stake = stake
        if not self.provisional:
            return
        self.score -= stake
        self.losses += 1
        self.last_match = int(at)

    def finish(self, won, at):
        if not self.provisional:
            self.score += (32 - self.stake) if won else -self.stake
            self.wins += won
            self.losses += not won
        elif won:
            self.score += 32
            self.wins += 1
            self.losses -= 1
        self.last_match = int(at)

    def leaderboard(self, at):
        return {'status': 'ok', 'total': 3581,
                'checked_at': datetime.fromtimestamp(at, timezone.utc).isoformat(),
                'players': {
                    OWNER: {'score': self.score, 'rank': 77, 'global_verified': True,
                            'details': {'wins': self.wins, 'losses': self.losses, 'internal': 1000,
                                        'last_match': self.last_match}},
                    OPPONENT: {'score': 2100, 'rank': 253},
                }}


class Season:
    def __init__(self, test):
        folder = tempfile.mkdtemp()
        # Cleanups run last-in first-out: the database closes before its folder goes.
        test.addCleanup(shutil.rmtree, folder, True)
        self.now = datetime(2026, 11, 20, 3, tzinfo=timezone.utc).timestamp()
        self.folder = Path(folder)
        self.board = Board(4300, 40, 15, self.now - 3600)
        self.patches = [patch('game_process.forts_running', return_value=True),
                        patch('steam_data.activity', return_value={}),
                        patch('match_history.time.time', side_effect=lambda: self.now)]
        for item in self.patches:
            item.start()
            test.addCleanup(item.stop)
        self.history = History(self.folder / 'data', [])
        test.addCleanup(self.history.close)

    def look(self):
        """Next reads the board (a periodic or post-game lookup)."""
        self.history.record_ranking_snapshot(SEASON, self.board.leaderboard(self.now), [OWNER, OPPONENT])

    def play(self, won, stake, look_before=False, look_at_start=True, look_after=True, log_upload=False):
        if look_before:
            self.look()
        self.now += 60  # commander select; the stake is booked
        self.board.book_stake(stake, self.now)
        self.now += 20  # loading; Forts creates the replay
        stamp = datetime.fromtimestamp(self.now).strftime('%Y%m%d_%H%M%S')
        filename = f'{SEASON}_Forts_Map_{stamp}.fwr'
        source = str(self.folder / 'users' / OWNER / 'replays' / filename)
        record, _ = self.history.add(replay_fixture(), filename, source, live=True, started_at=self.now)
        if look_at_start:
            self.look()
        self.now += 600
        self.board.finish(won, self.now)
        if log_upload:
            board = self.board
            self.history.record_game_upload(OWNER, board.score, 1000, board.wins, board.losses, self.now)
        self.now += 1
        self.history.add(replay_fixture() + filename.encode(), filename, source, winner=1 if won else 2,
                         outcome='winner', played_at_ns=int(self.now * 1e9))
        if look_after:
            self.now += 5
            self.look()
        self.now += 90  # back to the ranked screen and a new search
        return record['match_id']

    def changes(self):
        return {m['match_id']: m['rating_change'] for m in self.history.snapshot()['matches']}


class RatingStateTests(unittest.TestCase):
    def test_stake_booked_before_the_start_snapshot_still_gives_exact_changes(self):
        season = Season(self)
        season.look()
        plan = [(True, 19), (False, 12), (True, 25), (False, 20), (True, 9)]
        ids = [season.play(won, stake) for won, stake in plan]
        changes = season.changes()
        self.assertEqual([changes[i]['delta'] for i in ids], [13, -12, 7, -20, 23])
        self.assertTrue(all(changes[i]['status'] == 'confirmed' for i in ids))
        self.assertEqual(changes[ids[0]]['before_score'], 4300)

    def test_same_changes_if_the_game_uploaded_only_at_the_end(self):
        season = Season(self)
        season.board.provisional = False
        season.look()
        plan = [(True, 19), (False, 12), (True, 25)]
        ids = [season.play(won, stake) for won, stake in plan]
        self.assertEqual([season.changes()[i]['delta'] for i in ids], [13, -12, 7])

    def test_previous_game_resolves_when_post_game_checks_were_missed(self):
        # Steam paused right after each game; only a lookup during the next search
        # sees the result. The game before it must still get its exact change.
        season = Season(self)
        season.look()
        first = season.play(True, 19, look_after=False)
        self.assertEqual(season.changes()[first]['status'], 'pending')
        second = season.play(True, 14, look_before=True, look_after=False)
        changes = season.changes()
        self.assertEqual(changes[first]['delta'], 13)
        self.assertEqual(changes[second]['status'], 'pending')
        season.look()
        self.assertEqual(season.changes()[second]['delta'], 18)
        # A loss is final as soon as the stake is booked: the start snapshot is enough.
        third = season.play(False, 11, look_after=False)
        self.assertEqual(season.changes()[third]['delta'], -11)

    def test_game_without_any_new_state_is_not_given_the_previous_result(self):
        season = Season(self)
        season.look()
        first = season.play(True, 16)
        second = season.play(True, 16, look_at_start=False, look_after=False)
        changes = season.changes()
        self.assertEqual(changes[first]['delta'], 16)
        self.assertIsNone(changes[second]['delta'])
        season.look()
        self.assertEqual(season.changes()[second]['delta'], 16)

    def test_logged_upload_confirms_without_a_post_game_lookup(self):
        season = Season(self)
        season.look()
        game = season.play(True, 21, look_after=False, log_upload=True)
        change = season.changes()[game]
        self.assertEqual((change['status'], change['delta']), ('confirmed', 11))

    def test_logged_upload_must_fit_the_board(self):
        season = Season(self)
        season.look()
        history, now = season.history, season.now + 30
        # Which of the two numbers is the score is decided by the last Steam row.
        self.assertTrue(history.record_game_upload(OWNER, 1012, 4312, 41, 15, now))
        row = history.db.execute("SELECT score FROM ranking_snapshots WHERE source='log'").fetchone()
        self.assertEqual(row[0], 4312)
        self.assertFalse(history.record_game_upload(OWNER, 1012, 1013, 42, 15, now + 1))
        self.assertFalse(history.record_game_upload(OWNER, 4330, 1000, 10, 2, now + 2))

    def test_current_rating_moves_on_to_the_win_while_the_game_is_still_open(self):
        # The start snapshot holds the stake; Steam already shows the won row, but the
        # replay is not finished yet. The card must not stay on the stake.
        season = Season(self)
        season.look()
        season.now += 60
        season.board.book_stake(19, season.now)
        season.now += 20
        stamp = datetime.fromtimestamp(season.now).strftime('%Y%m%d_%H%M%S')
        filename = f'{SEASON}_Forts_Map_{stamp}.fwr'
        source = str(season.folder / 'users' / OWNER / 'replays' / filename)
        season.history.add(replay_fixture(), filename, source, live=True, started_at=season.now)
        season.look()
        self.assertEqual(season.history.owner_steam_id, OWNER)
        card = lambda: season.history._owner_rating(SEASON)['score']
        self.assertEqual(card(), 4281)
        season.now += 600
        season.board.finish(True, season.now)
        season.now += 5
        season.look()
        self.assertEqual(card(), 4313)
        # Steam answers once more from a stale copy of the stake: still the won row.
        won = season.board
        stale = Board(4281, 40, 16, season.now - 600)
        season.board = stale
        season.now += 30
        season.look()
        season.board = won
        self.assertEqual(card(), 4313)

    def test_finished_replay_imported_after_the_game_is_checked(self):
        # Next was opened between the game and the replay import: no live capture.
        season = Season(self)
        season.look()
        season.now += 60
        season.board.book_stake(18, season.now)
        season.look()
        season.now += 620
        season.board.finish(True, season.now)
        stamp = datetime.fromtimestamp(season.now - 600).strftime('%Y%m%d_%H%M%S')
        filename = f'{SEASON}_Forts_Map_{stamp}.fwr'
        source = str(season.folder / 'users' / OWNER / 'replays' / filename)
        season.now += 1
        record, _ = season.history.add(replay_fixture() + b'x', filename, source, winner=1, outcome='winner',
                                       played_at_ns=int(season.now * 1e9), started_at=season.now - 600)
        season.now += 5
        season.look()
        self.assertEqual(season.changes()[record['match_id']]['delta'], 14)


if __name__ == '__main__':
    unittest.main()
