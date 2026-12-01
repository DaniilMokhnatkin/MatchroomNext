import threading
import time
import unittest

from steam_service import NativeService, SteamTurn


class SteamTurnTests(unittest.TestCase):
    def test_urgent_rating_lookup_goes_before_waiting_background_work(self):
        turn, order = SteamTurn(), []
        turn.acquire()

        def background():
            with turn:
                order.append('radar')

        def rating():
            with turn.urgent():
                order.append('rating')

        first = threading.Thread(target=background)
        first.start()
        time.sleep(.05)
        second = threading.Thread(target=rating)
        second.start()
        deadline = time.monotonic() + 1
        while not turn.urgent_waiting() and time.monotonic() < deadline:
            time.sleep(.01)
        turn.release()
        first.join(1)
        second.join(1)
        self.assertEqual(order, ['rating', 'radar'])


class NativePauseTests(unittest.TestCase):
    def test_background_failures_do_not_pause_rating_lookups(self):
        service = NativeService()
        for _ in range(5):
            service._failed('background')
        self.assertGreater(service.paused_until['background'], time.monotonic() + 60)
        self.assertNotIn('rating', service.paused_until)
        for _ in range(8):
            service._failed('rating')
        self.assertLessEqual(service.paused_until['rating'] - time.monotonic(), 121)


if __name__ == '__main__':
    unittest.main()
