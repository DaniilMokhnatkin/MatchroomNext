"""Synthetic replay regressions; no personal replay or account data is shipped."""
import struct
import tempfile
import unittest
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from forts_replay import HEADER_END, STEAM_XOR, ReplayError, parse_replay
from match_history import History


def replay_fixture(signature=0x6E, map_path='maps/Desert Ruins/Desert Ruins.fwe'):
    data = bytearray(128)
    data[0] = signature
    struct.pack_into('<I', data, 1, 5)
    encoded_path = map_path.encode('utf-8')
    data += struct.pack('<I', len(encoded_path)) + encoded_path
    data += struct.pack('<iii', 1, 101, 2)
    for slot, name in enumerate(('Player One', 'Player Two')):
        record = bytearray(101)
        struct.pack_into('<iii', record, 0, slot, slot + 1, 101 + slot)
        encoded_name = name.encode('utf-16-le')
        record[12:12 + len(encoded_name)] = encoded_name
        steam_id = 0x0110000100000001 + slot
        low, high = 23 + slot, 41 + slot
        struct.pack_into('<IIQ', record, 65, low, high,
                         steam_id ^ ((high << 32) | low) ^ STEAM_XOR)
        data += record
    data += b'\xa1' * 4
    struct.pack_into('<I', data, 13, len(data))
    return data + HEADER_END


class ReplayCompatibilityTests(unittest.TestCase):
    def test_both_observed_signatures_keep_players_and_map(self):
        for signature in (0x67, 0x6E):
            with self.subTest(signature=signature):
                parsed = parse_replay(replay_fixture(signature))
                self.assertEqual(parsed['format_version'], 5)
                self.assertEqual(parsed['map'], 'Desert Ruins')
                self.assertEqual([p['role'] for p in parsed['players']], ['self', 'opponent'])
                self.assertEqual([p['steam_id'] for p in parsed['players']],
                                 [str(0x0110000100000001), str(0x0110000100000002)])

    def test_workshop_windows_map_path(self):
        parsed = parse_replay(replay_fixture(map_path='1234567890\\Custom Map.fwe'))
        self.assertEqual(parsed['map'], 'Custom Map')

    def test_unknown_signature_and_serialization_version_remain_rejected(self):
        bad_version = replay_fixture()
        struct.pack_into('<I', bad_version, 1, 6)
        for data in (replay_fixture(0x68), bad_version, replay_fixture()[:-4]):
            with self.subTest(prefix=bytes(data[:5])), self.assertRaises(ReplayError):
                parse_replay(data)

    def test_watcher_imports_new_replay_and_distinguishes_file_failure(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            folder = root / 'replays'
            folder.mkdir()
            (folder / '44_Forts v1.39.0_Map_20261027_153100_0_r215.fwr').write_bytes(replay_fixture())
            (folder / '44_bad.fwr').write_bytes(b'not a replay' * 3)
            with patch('game_process.forts_running', return_value=False), \
                    patch('steam_data.activity', return_value={'status': 'paused', 'game_running': False}):
                history = History(root / 'database', [str(folder)])
                try:
                    history.scan_once()
                    history.scan_once()
                    snapshot = history.snapshot()
                    self.assertEqual(snapshot['count'], 1)
                    self.assertEqual(snapshot['status']['folder_errors'], [])
                    self.assertEqual(len(snapshot['status']['replay_errors']), 1)
                    self.assertIn('44_bad.fwr', snapshot['status']['replay_errors'][0])
                    self.assertEqual(history.matches()[0]['map'], 'Desert Ruins')
                finally:
                    history.close()

    def test_missing_folder_is_reported_as_folder_failure(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            history = History(root / 'database', [str(root / 'missing')])
            try:
                history.scan_once()
                status = history.snapshot()['status']
                self.assertEqual(len(status['folder_errors']), 1)
                self.assertEqual(status['replay_errors'], [])
            finally:
                history.close()

    def test_ranked_win_ignores_steam_row_that_replaces_a_previous_loss(self):
        owner, opponent = (str(0x0110000100000001 + index) for index in range(2))
        scores = [4307, 4320, 4327, 4333, 4340]
        now = datetime(2026, 11, 20, 3, tzinfo=timezone.utc).timestamp()

        def leaderboard(score, wins, losses):
            return {'status': 'ok', 'total': 3581,
                    'checked_at': datetime.fromtimestamp(now, timezone.utc).isoformat(),
                    'players': {
                        owner: {'score': score, 'rank': 77, 'global_verified': True,
                                'details': {'wins': wins, 'losses': losses}},
                        opponent: {'score': 2100, 'rank': 253},
                    }}

        with tempfile.TemporaryDirectory() as temporary, \
                patch('game_process.forts_running', return_value=True), \
                patch('steam_data.activity', return_value={}), \
                patch('match_history.time.time', side_effect=lambda: now):
            history = History(Path(temporary), [])
            try:
                previous_ids = []
                for index, before in enumerate(scores):
                    stamp = datetime.fromtimestamp(now).strftime('%Y%m%d_%H%M%S')
                    filename = f'44_Forts_Map_{stamp}.fwr'
                    source = str(Path(temporary) / 'users' / owner / 'replays' / filename)
                    live, _ = history.add(replay_fixture(), filename, source, live=True, started_at=now)
                    match_id = live['match_id']
                    with patch('steam_data.rankings', return_value=leaderboard(before, 40 + index, 15)):
                        history._capture_live_match_ratings()

                    now += 120
                    history.add(replay_fixture() + filename.encode(), filename, source, winner=1,
                                outcome='winner', played_at_ns=int(now * 1e9))
                    now += 2
                    # For these matches Steam also served a globally corroborated row
                    # where an existing loss had become a win. A new game adds one
                    # result and leaves the other counter intact.
                    disputed = leaderboard(before + 32, 41 + index, 14)
                    with patch('steam_data.rankings', return_value=disputed):
                        history._capture_finished_match_ratings()
                    if index + 1 < len(scores):
                        previous_ids.append(match_id)
                    # The next trusted response may only arrive when the next
                    # replay starts. It still brackets the previous result.
                    now += 85

                changes = {m['match_id']: m['rating_change'] for m in history.snapshot()['matches']}
                self.assertEqual([changes[i]['delta'] for i in previous_ids], [13, 7, 6, 7])
                self.assertTrue(all(changes[i]['status'] == 'confirmed' for i in previous_ids))
                self.assertIsNone(changes[match_id]['delta'])
                self.assertEqual(history.snapshot()['owner_last_rating']['score'], 4340)
            finally:
                history.close()

    def test_auto_profile_follows_forts_even_after_importing_a_replay(self):
        author, actual = (str(0x0110000100000001 + index) for index in range(2))
        with tempfile.TemporaryDirectory() as temporary, closing(History(Path(temporary), [])) as history:
            history.sync_steam_owner(actual)
            history.add(replay_fixture(), '44_Forts_Copy_20261120_123000.fwr', source='import/copied.fwr')
            self.assertEqual(history.snapshot()['owner_steam_id'], actual)
            history.select_account('manual', author)
            history.sync_steam_owner(actual)
            self.assertEqual(history.snapshot()['owner_steam_id'], author)
            history.select_account('auto')
            self.assertEqual(history.snapshot()['owner_steam_id'], actual)


if __name__ == '__main__':
    unittest.main()
