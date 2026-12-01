from datetime import date
import unittest
from unittest.mock import patch

import ranking_seasons
from steam_native import find_active_board


class ActiveSeasonTests(unittest.TestCase):
    def test_calendar_remains_available_for_explicit_historical_dates(self):
        self.assertEqual(ranking_seasons.current_season(date(2026, 11, 30)), 44)
        self.assertEqual(ranking_seasons.current_season(date(2026, 12, 1)), 45)

    @patch('ranking_seasons._steam_season', None)
    @patch('ranking_seasons._next_probe', 0)
    @patch('ranking_seasons._calendar_season', return_value=45)
    @patch('ranking_seasons.monotonic', side_effect=[100, 161, 222, 283])
    @patch('steam_service.native.call', side_effect=[
        {'status': 'ok', 'season': 44},
        {'status': 'error'},
        {'status': 'ok', 'season': 45},
    ])
    def test_keeps_previous_season_until_steam_publishes_next(self, call, *_):
        ranking_seasons.refresh_steam_season()
        self.assertEqual(ranking_seasons.current_season(), 44)
        ranking_seasons.refresh_steam_season()
        self.assertEqual(ranking_seasons.current_season(), 44)
        ranking_seasons.refresh_steam_season()
        self.assertEqual(ranking_seasons.current_season(), 45)
        ranking_seasons.refresh_steam_season()
        self.assertEqual(call.call_count, 3)

    def test_board_names_follow_the_game(self):
        self.assertEqual(ranking_seasons.leaderboard_name(9), 's09_Multiplayer1')
        self.assertEqual(ranking_seasons.leaderboard_name(44), 's44_Multiplayer1')
        # Season 45 is the first board whose name Forts.exe keeps encrypted.
        self.assertEqual(ranking_seasons.leaderboard_name(45), 'Nje6cS2wNWtemRKTAGnAyvyxS9SxG2Vb')
        self.assertIsNone(ranking_seasons.leaderboard_name(46))

    @patch('ranking_seasons._steam_season', None)
    @patch('ranking_seasons._next_probe', 0)
    @patch('ranking_seasons._calendar_season', return_value=46)
    @patch('steam_service.native.call', side_effect=AssertionError('no Steam probe without a board name'))
    def test_unknown_board_follows_the_calendar_without_probing(self, call, *_):
        ranking_seasons.refresh_steam_season()
        self.assertEqual(ranking_seasons.current_season(), 46)
        call.assert_not_called()

    @patch('steam_service.native.call', side_effect=AssertionError('no Steam lookup without a board name'))
    def test_rankings_report_an_unknown_board_instead_of_a_failure(self, call):
        import steam_data
        result = steam_data.rankings(46, ['76561197960265729'], force=True)
        self.assertEqual((result['status'], result['reason']), ('unavailable', 'board_unknown'))
        self.assertIn('46', result['message'])
        call.assert_not_called()

    def test_falls_back_only_after_a_successful_board_not_found_response(self):
        requested = []

        def find(season):
            requested.append(season)
            return 987 if season == 44 else 0

        self.assertEqual(find_active_board(45, find), 44)
        self.assertEqual(requested, [45, 44])
        self.assertEqual(find_active_board(45, lambda _: 0), None)

        def unavailable(_):
            raise RuntimeError('Steam timed out')

        with self.assertRaisesRegex(RuntimeError, 'timed out'):
            find_active_board(45, unavailable)
