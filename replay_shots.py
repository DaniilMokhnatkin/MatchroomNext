"""Screenshots Forts records into ranked replays.

A ranked replay carries raw frames of the recorder's screen: message 0xE6 holds a
1024x576 BGRA picture (GL_BGRA, rows top-down), taken about once a minute of play.
Such a message fills a replay block of its own, many times larger than the others,
so the frames are found by reading only the block headers; just those blocks are
decompressed. Each frame becomes a PNG once and is kept in the cache folder.

Read-only: the replay file is never changed.
"""
from __future__ import annotations

import hashlib
import json
import logging
import lzma
import re
import struct
import threading
import zlib
from pathlib import Path

from forts_replay import HEADER_END, ReplayError, header_length

FRAME_RATE = 25                      # simulation frames per second of play
SHOT_TYPE = 0xE6
MESSAGE_MARK = b'\xab\xab\xab\xab'
SHOT_HEADER = 45                     # message body before the pixels
GL_BGRA, GL_RGBA = 0x80E1, 0x1908
MIN_SHOT_BLOCK = 512 * 1024          # ordinary blocks stay far below this
MAX_BLOCK = 64 * 1024 * 1024
MAX_SIDE = 4096
CACHE_VERSION = 1

_SHOT = re.compile(re.escape(MESSAGE_MARK) + rb'(.{4})' + re.escape(struct.pack('<I', SHOT_TYPE)), re.S)


def _blocks(stream, size):
    """(offset, raw size, compressed size) of every block, from the headers only."""
    stream.seek(0)
    start = header_length(stream.read(17))
    offset = start
    while offset + 29 <= size:
        stream.seek(offset)
        head = stream.read(17)
        if head[:4] != HEADER_END:
            break
        raw, total, again = struct.unpack_from('<III', head, 4)
        if raw != again or not 13 <= total or raw > MAX_BLOCK:
            break
        yield offset, raw, total
        offset += 12 + total


def _decompress(stream, offset, raw, total):
    stream.seek(offset + 16)
    props = stream.read(5)
    prop = props[0]
    lc, rest = prop % 9, prop // 9
    lp, pb = rest % 5, rest // 5
    if pb > 4:
        raise ReplayError('Неизвестное сжатие блока реплея.')
    filters = [{'id': lzma.FILTER_LZMA1, 'dict_size': struct.unpack_from('<I', props, 1)[0],
                'lc': lc, 'lp': lp, 'pb': pb}]
    compressed = stream.read(total - 13)
    return lzma.LZMADecompressor(format=lzma.FORMAT_RAW, filters=filters).decompress(compressed, max_length=raw)


def _shots_in(block):
    """Screenshot messages in one decompressed block: (header fields, pixels view)."""
    for found in _SHOT.finditer(block):
        length = struct.unpack('<I', found[1])[0]
        body = found.start() + 8
        if body + SHOT_HEADER > len(block):
            continue
        width, height, depth, kind, frame = struct.unpack_from('<5i', block, body + 24)
        if not (0 < width <= MAX_SIDE and 0 < height <= MAX_SIDE and depth in (3, 4)
                and kind in (GL_BGRA, GL_RGBA) and length == SHOT_HEADER + width * height * depth
                and body + length <= len(block) and frame >= 0):
            continue
        yield {'width': width, 'height': height, 'depth': depth, 'format': kind, 'frame': frame}, \
            memoryview(block)[body + SHOT_HEADER:body + length]


def read_shots(path):
    """Every screenshot of a replay as (info, raw pixels), in the order they were taken."""
    path = Path(path)
    size = path.stat().st_size
    shots = []
    with path.open('rb') as stream:
        for offset, raw, total in list(_blocks(stream, size)):
            if raw < MIN_SHOT_BLOCK:
                continue
            block = _decompress(stream, offset, raw, total)
            shots.extend((info, bytes(pixels)) for info, pixels in _shots_in(block))
    return shots


def to_png(info, pixels, scale=1):
    """A PNG of the raw frame; `scale` 2 keeps every second pixel for a small preview."""
    width, height, depth = info['width'], info['height'], info['depth']
    red, blue = (2, 0) if info['format'] == GL_BGRA else (0, 2)
    out_w, out_h = width // scale, height // scale
    stride, step = width * depth, depth * scale
    rows = []
    for y in range(0, out_h * scale, scale):
        row = pixels[y * stride:y * stride + out_w * step]
        rgb = bytearray(out_w * 3)
        rgb[0::3] = row[red::step]
        rgb[1::3] = row[1::step]
        rgb[2::3] = row[blue::step]
        rows.append(b'\x00' + bytes(rgb))

    def chunk(kind, body):
        return struct.pack('>I', len(body)) + kind + body + struct.pack('>I', zlib.crc32(kind + body) & 0xFFFFFFFF)

    return (b'\x89PNG\r\n\x1a\n'
            + chunk(b'IHDR', struct.pack('>IIBBBBB', out_w, out_h, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(b''.join(rows), 6))
            + chunk(b'IEND', b''))


class ReplayShots:
    """Lists and serves the screenshots of replay files, cached per file version."""

    def __init__(self, directory):
        self.directory = Path(directory)
        self.lock = threading.Lock()
        self.busy = {}

    def _folder(self, path):
        stat = path.stat()
        key = f'{CACHE_VERSION}|{path.resolve()}|{stat.st_size}|{stat.st_mtime_ns}'
        return self.directory / hashlib.sha1(key.encode('utf-8')).hexdigest()

    def _prepare(self, path):
        """Write the replay's frames to the cache once; later calls only read the list."""
        folder = self._folder(path)
        listing = folder / 'shots.json'
        with self.lock:
            gate = self.busy.setdefault(str(folder), threading.Lock())
        with gate:
            if listing.is_file():
                try:
                    return folder, json.loads(listing.read_text(encoding='utf-8'))
                except (OSError, ValueError):
                    pass
            shots = []
            folder.mkdir(parents=True, exist_ok=True)
            for index, (info, pixels) in enumerate(read_shots(path)):
                (folder / f'{index}.png').write_bytes(to_png(info, pixels))
                (folder / f'{index}-small.png').write_bytes(to_png(info, pixels, scale=2))
                shots.append({'index': index, 'frame': info['frame'],
                              'seconds': round(info['frame'] / FRAME_RATE, 1),
                              'width': info['width'], 'height': info['height']})
            temporary = listing.with_suffix('.tmp')
            temporary.write_text(json.dumps(shots), encoding='utf-8')
            temporary.replace(listing)
            return folder, shots

    def listing(self, path):
        try:
            return self._prepare(Path(path))[1]
        except ReplayError as exc:
            logging.info('No screenshots in %s: %s', path, exc)
            return []
        except (OSError, lzma.LZMAError, ValueError, struct.error):
            logging.exception('Could not read the screenshots of %s', path)
            return []

    def image(self, path, index, small=False):
        folder, shots = self._prepare(Path(path))
        if not any(shot['index'] == index for shot in shots):
            return None
        return (folder / f'{index}{"-small" if small else ""}.png').read_bytes()
