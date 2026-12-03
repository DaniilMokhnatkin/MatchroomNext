"""The state poll: large parts the window already holds are not sent again."""
import json
import threading
import unittest
from unittest.mock import patch
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from app_server import make_server


class FakeRadar:
    def __init__(self):
        self.value = {'status': 'ok', 'players': [{'steam_id': '76561198000000001', 'evidence': 'unknown'}]}

    def snapshot(self, owner_id=''):
        return json.loads(json.dumps(self.value))


class FakeLobbies:
    def __init__(self):
        self.value = {'status': 'ok', 'lobbies': [], 'game_running': False, 'fresh': False}

    def snapshot(self):
        return json.loads(json.dumps(self.value))


class FakeHistory:
    owner_steam_id = ''
    language = 'ru'

    def snapshot(self, since=None):
        return {'revision': '1', 'active_season': 45}


class StatePollTests(unittest.TestCase):
    def setUp(self):
        activity = patch('steam_data.activity', return_value={})
        activity.start()
        self.addCleanup(activity.stop)
        self.radar, self.lobbies = FakeRadar(), FakeLobbies()
        self.server = make_server([], history=FakeHistory(), radar=self.radar, lobbies=self.lobbies)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def poll(self, **query):
        url = f'http://127.0.0.1:{self.server.server_port}/api/state?' + urlencode(query)
        with urlopen(Request(url, headers={'X-Forts-Token': self.server.app_token}), timeout=5) as response:
            return json.loads(response.read())

    def test_radar_and_lobbies_come_again_only_when_they_changed(self):
        first = self.poll()
        self.assertIn('ranked_radar', first)
        self.assertIn('lobbies', first)
        known = {'rr': first['ranked_radar_digest'], 'lb': first['lobbies_digest']}
        same = self.poll(**known)
        self.assertNotIn('ranked_radar', same)
        self.assertNotIn('lobbies', same)
        self.assertEqual((same['ranked_radar_digest'], same['lobbies_digest']), (known['rr'], known['lb']))
        # A change in one part brings that part alone.
        self.radar.value['players'][0]['evidence'] = 'queue'
        changed = self.poll(**known)
        self.assertEqual(changed['ranked_radar']['players'][0]['evidence'], 'queue')
        self.assertNotIn('lobbies', changed)
        self.assertNotEqual(changed['ranked_radar_digest'], known['rr'])
        # A window that holds nothing yet, or an old digest, gets everything.
        self.assertIn('lobbies', self.poll(lb='0000'))


if __name__ == '__main__':
    unittest.main()
