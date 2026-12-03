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

    def sample(self, now, score, wins, losses, last_match=None, rank=4):
        details = {'wins': wins, 'losses': losses}
        if last_match:
            details['last_match'] = last_match
        row = {'rank': rank, 'score': score, 'details': details}
        self.radar.ingest_sample({
            'status': 'ok', 'season': self.radar.season, 'leaderboard_status': 'ok', 'top_status': 'ok',
            'players': {PLAYER: row}, 'top': [dict(row, steam_id=PLAYER)], 'presence': {},
        }, now=now)

    def player(self, now):
        return next(p for p in self.radar.snapshot(now=now)['players'] if p['steam_id'] == PLAYER)

    def games(self, now):
        return [(e['result'], e['delta']) for e in self.radar.snapshot(now=now)['events']]

    # Forts books a ranked game as a loss when it starts (the stake: losses + 1, score down)
    # and turns it into a win with 32 points back if the game is won.

    def test_a_won_game_is_a_win_not_its_stake(self):
        self.sample(1000, 4345, 41, 14, rank=6)
        self.sample(1030, 4320, 41, 15, rank=7)           # stake of 25 booked: the game is on
        self.assertEqual(self.games(1030), [('pending', -25)])
        self.assertEqual(self.player(1030)['evidence'], 'match')
        self.sample(1900, 4352, 42, 14, rank=3)           # won: the stake becomes a win, 32 back
        self.assertEqual(self.games(1900), [('win', 7)])
        player = self.player(1900)
        self.assertEqual((player['evidence'], player['recent_change']['result']), ('recent', 'win'))
        self.assertEqual(player['recent_change']['before_rank'], 6)
        self.assertEqual(player['recent_change']['rank'], 3)

    def test_a_stale_stake_row_after_the_win_changes_nothing(self):
        self.sample(1000, 4345, 41, 14)
        self.sample(1030, 4320, 41, 15)
        self.sample(1900, 4352, 42, 14, rank=3)
        self.sample(1930, 4320, 41, 15, rank=7)           # Steam answers from an older copy
        self.assertEqual(self.games(1930), [('win', 7)])
        self.assertEqual((self.player(1930)['rank'], self.player(1930)['score']), (3, 4352))

    def test_a_lost_game_ends_with_its_final_upload(self):
        self.sample(1000, 4345, 41, 14, last_match=900)
        self.sample(1030, 4326, 41, 15, last_match=1020)  # stake of 19
        self.sample(1060, 4326, 41, 15, last_match=1050)  # loading uploads again: still on
        self.assertEqual(self.games(1060), [('pending', -19)])
        self.sample(2200, 4326, 41, 15, last_match=2190)  # the final upload: the stake stays a loss
        self.assertEqual(self.games(2200), [('loss', -19)])
        self.assertEqual(self.player(2200)['recent_change']['detected_at'], 2190)

    def test_the_next_stake_ends_a_lost_game(self):
        self.sample(1000, 4345, 41, 14)
        self.sample(1030, 4326, 41, 15)
        self.sample(3000, 4326, 41, 15)
        self.sample(3030, 4310, 41, 16)                   # next game's stake of 16
        self.assertEqual(self.games(3030), [('pending', -16), ('loss', -19)])

    def test_a_win_followed_by_the_next_stake_still_counts_as_a_win(self):
        self.sample(1000, 4345, 41, 14)
        self.sample(1030, 4326, 41, 15)
        self.sample(3000, 4335, 42, 15)                   # won (4358), then booked 23 for the next game
        self.assertEqual(self.games(3000), [('pending', None), ('win', None)])

    def test_an_open_stake_without_news_ends_as_a_loss(self):
        self.sample(1000, 4345, 41, 14)
        self.sample(1030, 4326, 41, 15)
        self.assertEqual(self.player(1030 + 44 * 60)['evidence'], 'match')
        later = 1030 + 91 * 60
        for at in range(1060, later + 1, 30):
            self.sample(at, 4326, 41, 15)
        self.assertEqual(self.games(later), [('loss', -19)])
        self.assertEqual(self.player(later)['evidence'], 'unknown')   # it ended long ago

    def test_a_win_whose_stake_was_not_seen_has_no_change(self):
        self.sample(1000, 4320, 41, 15)                   # the radar starts during a game
        self.sample(1030, 4352, 42, 14)
        self.assertEqual(self.games(1030), [('win', None)])

    def test_open_game_survives_a_failed_read(self):
        self.sample(1000, 4345, 41, 14)
        self.sample(1030, 4320, 41, 15)
        self.radar.ingest_sample({'status': 'unavailable'}, now=1060)
        self.sample(1900, 4352, 42, 14)
        self.assertEqual(self.games(1900), [('win', 7)])

    def test_games_read_before_the_stake_was_understood_have_no_result(self):
        self.radar.db.execute('INSERT INTO events (season,steam_id,before_score,score,before_rank,rank,'
                              'detected_at,since,verified) VALUES (?,?,4345,4320,6,7,1000,970,1)',
                              (self.radar.season, PLAYER))
        event = self.radar.snapshot(now=1010)['events'][0]
        self.assertEqual((event['result'], event['delta']), (None, -25))
        self.sample(1020, 4320, 41, 15)
        self.assertIsNone(self.player(1020)['recent_change'])   # not shown as a finished game

    def test_last_activity_and_hours_come_from_finished_games(self):
        import time as clock
        self.sample(1000, 4320, 41, 15)
        self.sample(1030, 4345, 42, 15)
        snapshot = self.radar.snapshot(now=1030)
        row = next(p for p in snapshot['players'] if p['steam_id'] == PLAYER)
        self.assertEqual(row['last_active_at'], 1030)
        self.assertEqual(sum(snapshot['hours']), 1)
        self.assertEqual(snapshot['hours'][clock.localtime(1030).tm_hour], 1)

    def test_cached_top_is_not_current_after_a_failed_or_expired_read(self):
        self.sample(1000, 4320, 41, 15)
        self.assertEqual(len(self.radar.snapshot(now=1000)['top']), 1)
        self.assertEqual(self.radar.snapshot(now=1121)['top'], [])
        self.radar.ingest_sample({'status': 'unavailable'}, now=1030)
        failed = self.radar.snapshot(now=1030)
        self.assertEqual(failed['top'], [])
        self.assertEqual(failed['attempted_at'], 1030)
        self.assertEqual(failed['checked_at'], 1000)

    def test_current_top_counts_historical_tiers_and_excludes_players_who_dropped_out(self):
        fpl = '76561198000000002'
        self.radar.roster[fpl] = {'name': 'FPL player', 'fpl': [{'kind': 'medal'}]}
        self.sample(1000, 4320, 41, 15)
        rows = {
            PLAYER: {'rank': 91, 'score': 4271, 'details': {'wins': 41, 'losses': 17}},
            fpl: {'rank': 4, 'score': 4500, 'details': {'wins': 45, 'losses': 12}},
        }
        self.radar.ingest_sample({
            'status': 'ok', 'season': self.radar.season, 'leaderboard_status': 'ok', 'top_status': 'ok',
            'players': rows, 'top': [dict(rows[fpl], steam_id=fpl)], 'presence': {},
        }, now=1030)
        radar = self.radar.snapshot(now=1030)
        roster = {p['steam_id']: p for p in radar['players']}
        self.assertEqual(roster[PLAYER]['tier'], 'watched')
        self.assertFalse(roster[PLAYER]['current_top'])
        self.assertEqual(roster[fpl]['tier'], 'fpl')
        self.assertTrue(roster[fpl]['current_top'])
        self.assertEqual(next(t['count'] for t in radar['tiers'] if t['id'] == 'current'), 1)
        self.assertEqual(next(t['count'] for t in self.radar.snapshot(now=1151)['tiers']
                              if t['id'] == 'current'), 0)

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

    def test_the_won_row_beats_a_stale_copy_of_its_stake(self):
        won = {'score': 4352, 'rank': 3, 'details': {'wins': 42, 'losses': 14}}
        stake = {'score': 4320, 'rank': 7, 'details': {'wins': 41, 'losses': 15}}
        self.assertEqual(reconcile_global_entry(won, stake), dict(won, global_verified=False))
        self.assertEqual(reconcile_global_entry(stake, won), dict(won, global_verified=False))
