"""Screenshots Forts records into ranked replays (synthetic files only)."""
import lzma
import struct
import tempfile
import unittest
import zlib
from pathlib import Path
from unittest.mock import patch

import replay_shots
from replay_shots import GL_BGRA, ReplayShots, read_shots, to_png

FILTERS = [{'id': lzma.FILTER_LZMA1, 'dict_size': 1 << 20, 'lc': 3, 'lp': 0, 'pb': 2}]
WIDTH, HEIGHT = 1024, 576


def block(raw):
    """One replay block the way Forts writes it: marker, sizes, LZMA properties, data."""
    packed = lzma.compress(raw, format=lzma.FORMAT_RAW, filters=FILTERS)
    props = bytes([(2 * 5 + 0) * 9 + 3]) + struct.pack('<I', 1 << 20)
    total = len(packed) + 13
    return b'\xed\xd1\xed\xd1' + struct.pack('<III', len(raw), total, len(raw)) + props + packed + b'\0' * 4


def message(kind, body):
    return b'\xab\xab\xab\xab' + struct.pack('<I', 4 + len(body)) + struct.pack('<I', kind) + body


def screenshot(frame, first_pixel=(0, 0, 255, 0)):
    """A BGRA frame, rows top-down, its first pixel set apart from a grey rest."""
    pixels = bytearray(b'\x60\x60\x60\x00' * (WIDTH * HEIGHT))
    pixels[0:4] = bytes(first_pixel)
    head = bytes(20) + struct.pack('<5i', WIDTH, HEIGHT, 4, GL_BGRA, frame) + b'\0'
    return message(0xE6, head + bytes(pixels))


def replay(*blocks):
    header = bytes([0x6E]) + struct.pack('<I', 5) + bytes(8) + struct.pack('<I', 32) + bytes(15)
    return header + b''.join(blocks)


def png_pixel(png, x, y):
    """RGB of one pixel of a PNG written by to_png (filter 0 rows)."""
    width, height = struct.unpack('>II', png[16:24])
    data = png[33:]
    length = struct.unpack('>I', data[:4])[0]
    rows = zlib.decompress(data[8:8 + length])
    row = rows[y * (width * 3 + 1) + 1:(y + 1) * (width * 3 + 1)]
    return tuple(row[x * 3:x * 3 + 3]), (width, height)


class ReplayShotsTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)

    def write(self, name, data):
        path = self.folder / name
        path.write_bytes(data)
        return path

    def test_frames_are_read_from_their_own_large_blocks(self):
        path = self.write('ranked.fwr', replay(
            block(message(0xC4, bytes(160)) * 50),
            block(screenshot(5835)),
            block(message(0xC4, bytes(160)) * 50),
            block(screenshot(7507, first_pixel=(255, 0, 0, 0)))))
        shots = read_shots(path)
        self.assertEqual([info['frame'] for info, _ in shots], [5835, 7507])
        info, pixels = shots[0]
        self.assertEqual((info['width'], info['height'], len(pixels)), (WIDTH, HEIGHT, WIDTH * HEIGHT * 4))
        # BGRA becomes RGB, top row first.
        self.assertEqual(png_pixel(to_png(*shots[0]), 0, 0), ((255, 0, 0), (WIDTH, HEIGHT)))
        self.assertEqual(png_pixel(to_png(*shots[1]), 0, 0)[0], (0, 0, 255))
        self.assertEqual(png_pixel(to_png(*shots[0], scale=2), 0, 0), ((255, 0, 0), (WIDTH // 2, HEIGHT // 2)))

    def test_replays_without_frames_and_broken_files_give_none(self):
        casual = self.write('casual.fwr', replay(block(message(0xC4, bytes(160)) * 50)))
        self.assertEqual(read_shots(casual), [])
        broken = self.write('broken.fwr', b'not a replay at all')
        self.assertEqual(ReplayShots(self.folder / 'cache').listing(broken), [])

    def test_frames_are_converted_once_and_served_from_the_cache(self):
        path = self.write('ranked.fwr', replay(block(screenshot(7218))))
        cache = ReplayShots(self.folder / 'cache')
        listing = cache.listing(path)
        self.assertEqual(listing, [{'index': 0, 'frame': 7218, 'seconds': 288.7, 'width': WIDTH, 'height': HEIGHT}])
        with patch.object(replay_shots, 'read_shots', side_effect=AssertionError('read again')):
            self.assertEqual(cache.listing(path), listing)
            self.assertTrue(cache.image(path, 0).startswith(b'\x89PNG'))
            self.assertTrue(cache.image(path, 0, small=True).startswith(b'\x89PNG'))
            self.assertIsNone(cache.image(path, 1))


if __name__ == '__main__':
    unittest.main()
