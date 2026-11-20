import tempfile
import unittest
from unittest.mock import patch

from ranked_radar import RankedRadar
from steam_native import reconcile_global_entry


PLAYER = '76561198000000001'


class RadarTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        game = patch('ranked_radar.forts_running', return_value=True)
        game.start()
        self.addCleanup(game.stop)
        self.radar = RankedRadar(directory.name)
        self.addCleanup(self.radar.close)

    def sample(self, now, score, wins, losses):
        row = {'rank': 4, 'score': score, 'details': {'wins': wins, 'losses': losses}}
        self.radar.ingest_sample({
            'status': 'ok', 'season': self.radar.season, 'leaderboard_status': 'ok', 'top_status': 'ok',
            'players': {PLAYER: row}, 'top': [dict(row, steam_id=PLAYER)], 'presence': {},
        }, now=now)

    def test_replacing_a_loss_with_a_win_creates_no_activity(self):
        self.sample(1000, 4320, 41, 15)
        self.sample(1030, 4352, 42, 14)
        self.assertEqual(self.radar.snapshot(now=1030)['events'], [])
        self.sample(1060, 4327, 42, 15)
        self.assertEqual([e['delta'] for e in self.radar.snapshot(now=1060)['events']], [7])

    def test_cached_top_is_not_current_after_a_failed_or_expired_read(self):
        self.sample(1000, 4320, 41, 15)
        self.assertEqual(len(self.radar.snapshot(now=1000)['top']), 1)
        self.assertEqual(self.radar.snapshot(now=1121)['top'], [])
        self.radar.ingest_sample({'status': 'unavailable'}, now=1030)
        failed = self.radar.snapshot(now=1030)
        self.assertEqual(failed['top'], [])
        self.assertEqual(failed['attempted_at'], 1030)
        self.assertEqual(failed['checked_at'], 1000)

    def test_fresh_public_lobby_confirms_queue_without_steam_friends(self):
        lobby = {'owner_id': PLAYER, 'ranked': True, 'in_progress': False,
                 'players': 1, 'max_players': 2, 'season': self.radar.season, 'password': False}
        self.radar.lobby_snapshot = lambda: {'game_running': True, 'fresh': True, 'lobbies': [lobby]}
        self.sample(1000, 4320, 41, 15)
        self.assertEqual(self.radar.snapshot(now=1000)['level'], 'queue')
        self.radar.lobby_snapshot = lambda: {'game_running': True, 'fresh': False, 'lobbies': [lobby]}
        self.assertEqual(self.radar.snapshot(now=1030)['level'], 'unknown')

    def test_score_and_counters_stay_together_when_steam_rows_disagree(self):
        own = {'score': 4352, 'rank': 53, 'details': {'wins': 42, 'losses': 14}}
        global_row = {'score': 4327, 'rank': 65, 'details': {'wins': 42, 'losses': 15}}
        for result in (reconcile_global_entry(own, global_row), reconcile_global_entry(global_row, own)):
            self.assertEqual(result, dict(global_row, global_verified=False))
