import shutil
import tempfile
import unittest
from pathlib import Path

from steam_native import milestone_scores


class MilestoneTests(unittest.TestCase):
    def test_scores_at_places_above_the_player(self):
        top = [(1, 5600), (2, 5500), (10, 5000), (11, 4990), (19, 4800), (21, 4790), (50, 4420), (100, 4100)]
        # A tie hides place 20: the nearest place above it stands in. Place 100 is below us.
        self.assertEqual(milestone_scores(top, 65), {1: 5600, 10: 5000, 20: 4800, 50: 4420})
        self.assertEqual(milestone_scores(top, 1), {})

    def test_history_keeps_milestones_with_the_gap(self):
        from match_history import History
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        history = History(Path(folder))
        self.addCleanup(history.close)
        owner = '76561197960265729'
        history.owner_steam_id = owner
        history.record_leaderboard_gap(45, owner, {
            'rank': 65, 'score': 4299, 'leader_above_status': 'ok', 'leader_above': {'rank': 64, 'score': 4311},
            'points_to_overtake': 13, 'milestones': {50: 4420, 10: 5000}}, '2026-12-01T10:00:00Z')
        gap = history.snapshot()['owner_rank_gap']
        self.assertEqual(gap['milestones'], {'50': 4420, '10': 5000})


if __name__ == '__main__':
    unittest.main()
