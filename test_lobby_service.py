import json
import queue
import shutil
import tempfile
import unittest
from unittest.mock import patch

import lobby_service
from lobby_service import LobbyService


class FakeHelper:
    """A helper process that answers every command until it is told to die."""

    def __init__(self, service, answers=True):
        self.service, self.answers, self.exit_code = service, answers, None
        self.stdin = self
        self.stdout = None

    def write(self, line):
        if self.exit_code is not None:
            raise OSError('pipe closed')
        if self.answers:
            self.service.responses.put({'status': 'ok', 'echo': json.loads(line)['command']})

    def flush(self):
        pass

    def close(self):
        pass

    def poll(self):
        return self.exit_code

    def kill(self):
        self.exit_code = 1

    def wait(self, timeout=None):
        return self.exit_code


class HelperRestartTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, directory, True)
        self.service = LobbyService(directory)
        self.started = []

        def start():
            self.service.responses = queue.Queue()
            helper = FakeHelper(self.service)
            self.started.append(helper)
            self.service.process = helper
        patcher = patch.object(self.service, '_start_helper', side_effect=start)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_dead_helper_is_restarted_after_a_pause(self):
        clock = [100.0]
        with patch('lobby_service.time.monotonic', side_effect=lambda: clock[0]):
            self.assertEqual(self.service._request('status')['echo'], 'status')
            self.started[0].exit_code = 1  # the bridge crashed
            with self.assertRaisesRegex(RuntimeError, 'перезапустится'):
                self.service._request('status')
            self.assertEqual(len(self.started), 1)
            clock[0] += 6
            self.assertEqual(self.service._request('read')['echo'], 'read')
        self.assertEqual(len(self.started), 2)
        self.assertEqual(self.service.helper_failures, 0)

    def test_pause_grows_while_the_helper_keeps_failing(self):
        def start_dead():
            helper = FakeHelper(self.service, answers=False)
            helper.exit_code = 1  # every new helper dies at once
            self.service.process = helper
        self.service._start_helper.side_effect = start_dead
        clock = [0.0]
        pauses = []
        with patch('lobby_service.time.monotonic', side_effect=lambda: clock[0]):
            for _ in range(9):
                with self.assertRaises(RuntimeError):
                    self.service._request('status')
                pauses.append(self.service.helper_retry_at - clock[0])
                clock[0] = self.service.helper_retry_at
        self.assertEqual(pauses[:4], [5, 10, 20, 40])
        self.assertEqual(max(pauses), lobby_service.HELPER_MAX_PAUSE_SECONDS)

    def test_hung_helper_is_killed_and_replaced(self):
        self.service._request('status')
        self.started[0].answers = False
        with patch.object(queue.Queue, 'get', side_effect=queue.Empty):
            with self.assertRaisesRegex(RuntimeError, 'не отвечает'):
                self.service._request('status')
        self.assertEqual(self.started[0].exit_code, 1)
        self.assertIsNone(self.service.process)



HOST = '76561197960270008'
ROOM = '109775242275369180'


class FavoriteHostTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.directory, True)
        self.service = LobbyService(self.directory)
        self.sent = []

        class Notifier:
            def favorite_room(inner, host, room, more=0):
                self.sent.append((host, room, more))
        self.service.notifier = Notifier()

    def state(self, *rooms):
        return {'fresh': True, 'game_running': True, 'lobbies': [
            {'id': room_id, 'name': name, 'host': 'Tidewater', 'owner_id': owner} for room_id, name, owner in rooms]}

    def test_favourite_hosts_are_saved_and_checked(self):
        self.assertEqual(self.service.configure(favorite_host=HOST)['favorite_hosts'], [HOST])
        self.assertEqual(LobbyService(self.directory).snapshot()['favorite_hosts'], [HOST])
        self.assertEqual(self.service.configure(favorite_host=HOST)['favorite_hosts'], [])
        with self.assertRaises(ValueError):
            self.service.configure(favorite_host=ROOM)

    def test_a_new_room_of_a_favourite_host_is_announced_once(self):
        self.service.configure(favorite_host=HOST)
        other = '76561197960270009'
        self.service._publish(self.state((ROOM, 'Old room', HOST)))          # already open when Next started
        self.service._publish(self.state((ROOM, 'Old room', HOST), ('109775242275369181', 'Evening', HOST),
                                         ('109775242275369182', 'Someone else', other)))
        self.service._publish(self.state(('109775242275369181', 'Evening', HOST)))
        self.assertEqual(self.sent, [('Tidewater', 'Evening', 0)])

if __name__ == '__main__':
    unittest.main()
