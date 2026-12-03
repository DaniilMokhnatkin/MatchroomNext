"""Persistent match metadata and a polling watcher; never modifies replay files."""
from __future__ import annotations
from contextlib import closing
import hashlib
import json
import logging
from pathlib import Path
import re
import sqlite3
import threading
import time
from datetime import datetime, timezone
from ranked_scores import counters_advance, progress, result_counters
from ranking_seasons import board_unknown_message, current_season, leaderboard_name, season_end_date

RANKED_REPLAY_PATTERN = re.compile(r'^(?P<season>[1-9][0-9]{0,2})_', re.IGNORECASE)
RATING_CONFIRMATION_SECONDS = 30 * 60
RATING_CONFIRMATION_INTERVAL_SECONDS = 5
# After the first minutes a finished game is checked twice a minute until its deadline.
RATING_SLOW_POLL_AFTER_SECONDS = 3 * 60
RATING_SLOW_POLL_SECONDS = 30
# Unconfirmed games stay open to later observations for a day.
RATING_RECHECK_SECONDS = 24 * 3600
# Forts books the stake (a provisional loss) around commander select and launch,
# at most this long before the replay file is created.
STAKE_LEAD_SECONDS = 5 * 60
# The previous game's final upload is written within this time of its replay closing.
FINAL_UPLOAD_GRACE_SECONDS = 10
RATING_CALCULATION_VERSION = 4
RATING_UNVERIFIED = 'Steam не подтвердил изменение очков за этот матч.'
# A score read later than this after the game started is not the game's starting point.
LIVE_BASELINE_WINDOW_SECONDS = 10 * 60


def ranked_season(filename: str) -> int | None:
    """Return the season prefix from a Forts ranked replay filename."""
    match = RANKED_REPLAY_PATTERN.match(Path(filename).name)
    return int(match['season']) if match else None


def is_ranked_replay(filename: str) -> bool:
    return ranked_season(filename) is not None


def _file_hash(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


COMMANDER_LINE = re.compile(r'Team([12]) commander:\s*(commander-[a-z0-9-]+)?\s*$', re.I)
SAVED_LINE = re.compile(r'Replay saved as replays/([^/\\]+\.fwr)\s*$', re.I)
MAX_COMMANDER_LOG = 32 * 1024 * 1024


class CommanderLog:
    """Commander picks per saved replay, read incrementally from a Forts log.

    log.txt grows during every game; only the new complete lines are decoded.
    A rewritten file (Forts starts a new log each launch) is read from the start.
    """

    def __init__(self, path: Path):
        self.path = Path(path)
        self._reset(None)

    def _reset(self, identity):
        self.identity, self.offset, self.encoding = identity, 0, None
        self.chosen, self.matches = {}, {}

    def update(self) -> bool:
        """Read what was appended; True when a new game's commanders were found."""
        stat = self.path.stat()
        identity = getattr(stat, 'st_birthtime_ns', None) or stat.st_ctime_ns
        if identity != self.identity or stat.st_size < self.offset:
            self._reset(identity)
        if stat.st_size == self.offset or (self.offset == 0 and stat.st_size > MAX_COMMANDER_LOG):
            return False
        with open(self.path, 'rb') as stream:
            stream.seek(self.offset)
            data = stream.read(stat.st_size - self.offset)
        if self.encoding is None:
            # Forts writes UTF-16 LE with a BOM; older copied logs may be UTF-8.
            for bom, encoding in ((b'\xff\xfe', 'utf-16-le'), (b'\xfe\xff', 'utf-16-be'), (b'\xef\xbb\xbf', 'utf-8')):
                if data.startswith(bom):
                    self.encoding, data = encoding, data[len(bom):]
                    self.offset += len(bom)
                    break
            else:
                self.encoding = 'utf-8'
        newline = '\n'.encode(self.encoding)
        end = data.rfind(newline)
        while end > 0 and len(newline) == 2 and end % 2:
            end = data.rfind(newline, 0, end)
        if end < 0:
            return False
        chunk = data[:end + len(newline)]
        self.offset += len(chunk)
        found = False
        for line in chunk.decode(self.encoding, errors='replace').splitlines():
            side = COMMANDER_LINE.search(line)
            if side:
                self.chosen[side[1]] = side[2] or ''
                continue
            saved = SAVED_LINE.search(line)
            if saved:
                if len(self.chosen) == 2 and any(self.chosen.values()):
                    self.matches[saved[1].casefold()] = {k: v for k, v in self.chosen.items() if v}
                    found = True
                self.chosen = {}
        return found


def _commanders_from_log(path: Path) -> dict[str, dict[str, str]]:
    """Read commander choices recorded alongside the exact saved replay name."""
    reader = CommanderLog(path)
    reader.update()
    return reader.matches


def _match_identity(record: dict, content_key: str) -> str:
    """Build a stable game id without treating identical headers as one game.

    Forts can write the same header for several consecutive games against the
    same player.  The ranked filename timestamp is the per-game identifier.
    """
    date = record.get('date') or ''
    if not date:
        return content_key
    players = sorted(
        (str(player.get('steam_id') or ''), int(player.get('side') or 0))
        for player in record.get('players', [])
    )
    value = json.dumps({
        'season': record.get('season'), 'date': date,
        'map': record.get('map') or '', 'players': players,
    }, ensure_ascii=True, sort_keys=True, separators=(',', ':')).encode()
    return hashlib.sha256(b'forts-match-v2\0' + value).hexdigest()


def _match_epoch(value: str) -> float | None:
    """Interpret Forts' filename timestamp in the computer's local timezone."""
    if not value:
        return None
    try:
        return datetime.strptime(value, '%Y%m%d_%H%M%S').astimezone(timezone.utc).timestamp()
    except ValueError:
        return None


def _replay_started_at(path: Path, filename: str) -> float | None:
    from replay_files import recorded_start
    return recorded_start(path, filename=filename)


def _game_start(record):
    return record.get('replay_started_at') or record.get('live_discovered_at') or record.get('match_epoch') or 0


def discover_replays():
    try:
        from steam_native import locate_dll
        users = locate_dll().parent / 'users'
        return [str(p) for p in users.glob('*/replays') if p.is_dir()]
    except (OSError, RuntimeError):
        return []


class History:
    # Parsed archive cache; see _parsed_archive (start-up already reads it).
    _archive = None

    def __init__(self, directory: Path, folders=None):
        from replay_files import file_played_at_ns
        directory.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.db = sqlite3.connect(directory / 'history.sqlite3', check_same_thread=False)
        self.db.execute('PRAGMA journal_mode=WAL')
        self.db.execute('CREATE TABLE IF NOT EXISTS matches (id TEXT PRIMARY KEY, date TEXT NOT NULL, data TEXT NOT NULL)')
        self.db.execute('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
        # Replays already imported as they are now (size and time): start-up no longer re-reads the archive.
        self.db.execute('CREATE TABLE IF NOT EXISTS imported_files (source TEXT PRIMARY KEY, size INTEGER, mtime_ns INTEGER)')
        # The player's own notes about a match ("rushed the mines"), searchable in the archive.
        self.db.execute('CREATE TABLE IF NOT EXISTS match_notes (match_id TEXT PRIMARY KEY, note TEXT NOT NULL, updated_at REAL NOT NULL)')
        # The player's notes about other players ("rushes mines, keep flak ready").
        self.db.execute('CREATE TABLE IF NOT EXISTS player_notes (steam_id TEXT PRIMARY KEY, note TEXT NOT NULL, updated_at REAL NOT NULL)')
        self.db.execute('''CREATE TABLE IF NOT EXISTS ranking_snapshots (
            season INTEGER NOT NULL, steam_id TEXT NOT NULL, observed_at REAL NOT NULL,
            rank INTEGER, score INTEGER, total INTEGER,
            PRIMARY KEY (season, steam_id, observed_at))''')
        self.db.execute('CREATE INDEX IF NOT EXISTS ranking_lookup ON ranking_snapshots(season, steam_id, observed_at DESC)')
        self.db.execute('''CREATE TABLE IF NOT EXISTS match_ranking_snapshots (
            match_id TEXT NOT NULL, season INTEGER NOT NULL, steam_id TEXT NOT NULL,
            observed_at REAL NOT NULL, rank INTEGER, score INTEGER, total INTEGER,
            PRIMARY KEY (match_id, steam_id))''')
        self.db.execute('''CREATE TABLE IF NOT EXISTS match_rating_changes (
            match_id TEXT PRIMARY KEY, season INTEGER NOT NULL, steam_id TEXT,
            status TEXT NOT NULL, before_rank INTEGER, before_score INTEGER,
            after_rank INTEGER, after_score INTEGER, delta INTEGER,
            started_at REAL NOT NULL, deadline REAL NOT NULL, observed_at REAL,
            message TEXT)''')
        self.db.execute('''CREATE TABLE IF NOT EXISTS leaderboard_gaps (
            season INTEGER NOT NULL, steam_id TEXT NOT NULL, data TEXT NOT NULL,
            PRIMARY KEY (season,steam_id))''')
        for table in ('match_ranking_snapshots', 'match_rating_changes'):
            columns = {row[1] for row in self.db.execute(f'PRAGMA table_info({table})')}
            if 'global_verified' not in columns:
                self.db.execute(f'ALTER TABLE {table} ADD COLUMN global_verified INTEGER NOT NULL DEFAULT 0')
        change_columns = {row[1] for row in self.db.execute('PRAGMA table_info(match_rating_changes)')}
        if 'calculation_version' not in change_columns:
            self.db.execute('ALTER TABLE match_rating_changes ADD COLUMN calculation_version INTEGER NOT NULL DEFAULT 0')
        snapshot_columns = {row[1] for row in self.db.execute('PRAGMA table_info(ranking_snapshots)')}
        for column in ('wins', 'losses', 'last_match', 'global_verified'):
            if column not in snapshot_columns:
                self.db.execute(f'ALTER TABLE ranking_snapshots ADD COLUMN {column} INTEGER')
        if 'source' not in snapshot_columns:
            # NULL: Steam leaderboard; 'log': UploadLeaderboardScore line in the Forts log.
            self.db.execute('ALTER TABLE ranking_snapshots ADD COLUMN source TEXT')
        # Older Matchroom versions imported every .fwr. Keep only files that
        # use Forts' numeric ranked-season filename prefix.
        rows = self.db.execute('SELECT id, data FROM matches').fetchall()
        rebuilt = {}
        for old_id, raw in rows:
            record = json.loads(raw)
            if not is_ranked_replay(record.get('file', '')):
                continue
            season = ranked_season(record.get('file', ''))
            if season is not None and record.get('season') != season:
                record['season'] = season
            record.setdefault('match_epoch', _match_epoch(record.get('date', '')))
            if 'outcome' not in record:
                winner, outcome = None, 'unknown'
                source = record.get('source')
                try:
                    if source and Path(source).is_file():
                        from forts_replay import read_replay_winner
                        winner, outcome = read_replay_winner(Path(source))
                except (OSError, ValueError):
                    pass
                record.update(winner_side=winner, outcome=outcome)
            content_key = record.get('content_key') or old_id
            record['content_key'] = content_key
            record.setdefault('imported_at', 0)
            source = record.get('source')
            if source:
                try:
                    source_path = Path(source)
                    if source_path.is_file():
                        if not record.get('live_discovered_at') or not record.get('played_at_ns'):
                            record['played_at_ns'] = file_played_at_ns(source_path)
                        started_at = _replay_started_at(source_path, record.get('file', ''))
                        if started_at is not None:
                            record['replay_started_at'] = started_at
                        if not record.get('file_hash'):
                            record['file_hash'] = _file_hash(source_path)
                except OSError:
                    pass
            match_id = _match_identity(record, content_key)
            record['match_id'] = match_id
            previous = rebuilt.get(match_id)
            if previous is None or (previous.get('outcome') == 'unknown' and record.get('outcome') != 'unknown'):
                rebuilt[match_id] = record
        by_hash = {}
        for match_id, record in list(rebuilt.items()):
            file_hash = record.get('file_hash')
            if file_hash and file_hash in by_hash:
                kept_id = by_hash[file_hash]
                kept = rebuilt[kept_id]
                if kept.get('outcome') == 'unknown' and record.get('outcome') != 'unknown':
                    kept['winner_side'] = record.get('winner_side')
                    kept['outcome'] = record.get('outcome')
                if not kept.get('commanders') and record.get('commanders'):
                    kept['commanders'] = record['commanders']
                if not kept.get('replay_started_at') and record.get('replay_started_at'):
                    kept['replay_started_at'] = record['replay_started_at']
                new_time, old_time = record.get('played_at_ns') or 0, kept.get('played_at_ns') or 0
                if new_time and (not old_time or new_time < old_time):
                    kept.update(file=record.get('file'), date=record.get('date'),
                                source=record.get('source'), played_at_ns=new_time)
                del rebuilt[match_id]
            elif file_hash:
                by_hash[file_hash] = match_id
        # Re-key old databases and collapse rows that describe the same ranked
        # game. This also repairs duplicates created by earlier builds.
        self.db.execute('DELETE FROM matches')
        self.db.executemany(
            'INSERT INTO matches VALUES (?,?,?)',
            ((match_id, record.get('date') or '', json.dumps(record, ensure_ascii=True))
             for match_id, record in rebuilt.items()))
        self.db.commit()
        saved = self.db.execute("SELECT value FROM settings WHERE key='watch'").fetchone()
        self.config = json.loads(saved[0]) if saved else {'enabled': True, 'folders': folders if folders is not None else discover_replays()}
        saved_language = self.db.execute("SELECT value FROM settings WHERE key='language'").fetchone()
        language_file = directory / 'ui-language.txt'
        if saved_language and saved_language[0] in ('ru', 'en'):
            self.language = saved_language[0]
        else:
            try:
                preferred = language_file.read_text(encoding='utf-8').strip().lower()
            except OSError:
                preferred = 'ru'
            self.language = preferred if preferred in ('ru', 'en') else 'ru'
            self.db.execute("INSERT OR REPLACE INTO settings VALUES ('language',?)", (self.language,))
            self.db.commit()
        self._steam_owner_id = ''
        owner = self.db.execute("SELECT value FROM settings WHERE key='owner_steam_id'").fetchone()
        latest_owner = self._latest_match_owner_id()
        self.owner_steam_id = (latest_owner or
                               (owner[0] if owner and self._valid_owner_id(owner[0]) else
                                self._folder_owner_id()))
        saved_mode = self.db.execute("SELECT value FROM settings WHERE key='owner_mode'").fetchone()
        self.owner_mode = 'manual' if saved_mode and saved_mode[0] == 'manual' else 'auto'
        if self.owner_mode == 'manual' and owner and self._valid_owner_id(owner[0]):
            self.owner_steam_id = owner[0]
        if self.owner_mode == 'auto' and latest_owner and (not owner or owner[0] != latest_owner):
            self.db.execute("INSERT OR REPLACE INTO settings VALUES ('owner_steam_id',?)", (latest_owner,))
            self.db.commit()
        self.revision = time.time_ns()
        self.status = {'scanning': False, 'checked': 0, 'errors': [],
                       'folder_errors': [], 'replay_errors': [], 'last_scan': None}
        self.stop_event = threading.Event()
        self.thread = None
        self.seen = {}
        self.pending = {}
        self.header_seen = set()
        self.imported = {source: (size, mtime) for source, size, mtime
                         in self.db.execute('SELECT source,size,mtime_ns FROM imported_files')}
        self.known_profiles = {}
        self.log_readers = {}
        # (commander picks known, history revision) at the last pass over the archive.
        self.commander_sync = None
        self.rating_status = {'last_checked': None, 'status': 'waiting', 'message': None}
        self.rating_thread = None
        self.rating_wake = threading.Event()
        self.finished_checked = {}
        self.live_rating_pending = {}
        # Header of the replay Forts is writing right now (both Steam IDs are known at launch).
        self.latest_live = None
        for record in rebuilt.values():
            if record.get('live_discovered_at') and record.get('outcome') == 'unknown':
                ids = {p['steam_id'] for p in record.get('players', []) if p.get('steam_id')}
                captured = {row[0] for row in self.db.execute(
                    'SELECT steam_id FROM match_ranking_snapshots WHERE match_id=? AND score IS NOT NULL',
                    (record['match_id'],)).fetchall()}
                if not ids <= captured:
                    self.live_rating_pending[record['match_id']] = (int(record['season']), sorted(ids))
        self._repair_match_ratings(directory)

    def add(self, data: bytes, filename: str, source=None, winner=None, outcome=None,
            file_hash=None, played_at_ns=None, live=False, started_at=None):
        from forts_replay import header_length, parse_replay, winner_from_bytes
        season = ranked_season(filename)
        if season is None:
            raise ValueError('В Matchroom добавляются только рейтинговые реплеи: имя файла должно начинаться с номера сезона, например «43_».')
        header = data[:header_length(data) + 4]
        content_key = hashlib.sha256(header).hexdigest()
        parsed = parse_replay(header, filename)
        if outcome is None:
            winner, outcome = winner_from_bytes(data) if len(data) > len(header) else (None, 'unknown')
        if file_hash is None and len(data) > len(header):
            file_hash = hashlib.sha256(data).hexdigest()
        stamp = re.search(r'_(20\d{6}_\d{6})', filename)
        date = stamp[1] if stamp else ''
        parsed.update(date=date, source=source, season=season, content_key=content_key,
                      winner_side=winner, outcome=outcome, imported_at=time.time_ns(),
                      file_hash=file_hash, played_at_ns=played_at_ns or 0,
                      match_epoch=_match_epoch(date))
        if started_at is not None:
            parsed['replay_started_at'] = started_at
        if live:
            parsed['live_discovered_at'] = time.time()
        match_id = _match_identity(parsed, content_key)
        parsed['match_id'] = match_id
        with self.lock:
            existing = self.db.execute('SELECT data FROM matches WHERE id=?', (match_id,)).fetchone()
            if not existing and file_hash:
                candidate = self._parsed_archive()[2].get(file_hash)
                if candidate:
                    existing = (json.dumps(candidate, ensure_ascii=True),)
                    match_id = candidate['match_id']
                    parsed['match_id'] = match_id
            # A manually renamed copy may no longer carry its original timestamp.
            # In that case the header fingerprint is still safe for de-duplication.
            if not existing and not date:
                candidate = self._parsed_archive()[3].get(content_key)
                if candidate:
                    existing = (json.dumps(candidate, ensure_ascii=True),)
                    match_id = candidate['match_id']
                    parsed['match_id'] = match_id
            if existing:
                saved = json.loads(existing[0])
                changed = False
                visible_changed = False
                if live and not saved.get('live_discovered_at'):
                    saved['live_discovered_at'] = parsed['live_discovered_at']
                    changed = True
                if started_at is not None and saved.get('replay_started_at') != started_at:
                    saved['replay_started_at'] = started_at
                    changed = visible_changed = True
                finished = saved.get('outcome') == 'unknown' and outcome != 'unknown'
                if saved.get('outcome') == 'unknown' and outcome != 'unknown':
                    saved.update(winner_side=winner, outcome=outcome)
                    changed = visible_changed = True
                if source and (not saved.get('source') or saved.get('source') == source):
                    if played_at_ns and (not saved.get('played_at_ns') or finished):
                        saved['played_at_ns'] = played_at_ns
                        changed = visible_changed = True
                    if file_hash and saved.get('file_hash') != file_hash:
                        saved['file_hash'] = file_hash
                        changed = True
                if source and not saved.get('source'):
                    saved['source'] = source
                    changed = True
                if changed:
                    self.db.execute('UPDATE matches SET data=? WHERE id=?',
                                    (json.dumps(saved, ensure_ascii=True), match_id))
                    self.db.commit()
                    if visible_changed:
                        self.revision += 1
                if finished and (saved.get('live_discovered_at') or self._recently_ended(saved)):
                    self._queue_finished_match_rating(match_id, saved)
                if live:
                    self.latest_live = dict(saved)
                if live and not self.db.execute(
                        'SELECT 1 FROM match_ranking_snapshots WHERE match_id=? LIMIT 1',
                        (match_id,)).fetchone():
                    self.live_rating_pending[match_id] = (season, sorted({
                        p['steam_id'] for p in saved.get('players', []) if p.get('steam_id')}))
                    self.rating_wake.set()
                self._sync_owner_to_latest_match()
                return saved, False
            self.db.execute('INSERT INTO matches VALUES (?,?,?)', (match_id, date, json.dumps(parsed, ensure_ascii=True)))
            self.db.commit()
            self.revision += 1
            self._sync_owner_to_latest_match()
            if not live and parsed.get('outcome') not in (None, 'unknown') and self._recently_ended(parsed):
                self._queue_finished_match_rating(match_id, parsed)
            if live:
                self.latest_live = dict(parsed)
                self.live_rating_pending[match_id] = (season, sorted({
                    p['steam_id'] for p in parsed.get('players', []) if p.get('steam_id')}))
                self.rating_wake.set()
        return parsed, True

    def _set_match_rating_change(self, match_id, season, steam_id, status, *,
                                 before_rank=None, before_score=None, after_rank=None,
                                 after_score=None, delta=None, started_at=None,
                                 deadline=None, observed_at=None, message=None, global_verified=False,
                                 calculation_version=0):
        now = time.time()
        self.db.execute(
            'INSERT OR REPLACE INTO match_rating_changes '
            '(match_id,season,steam_id,status,before_rank,before_score,after_rank,after_score,delta,started_at,deadline,observed_at,message,global_verified,calculation_version) '
            'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            (match_id, int(season), steam_id, status, before_rank, before_score,
             after_rank, after_score, delta, started_at if started_at is not None else now,
             deadline if deadline is not None else now, observed_at, message, int(global_verified), calculation_version))
        self.db.commit()
        self.revision += 1

    @staticmethod
    def _recently_ended(record):
        ended = (record.get('played_at_ns') or 0) / 1_000_000_000
        return bool(ended) and 0 <= time.time() - ended <= RATING_CONFIRMATION_SECONDS

    def _queue_finished_match_rating(self, match_id, record):
        """Open a post-game check; any leaderboard observation may complete it later."""
        previous = self.db.execute(
            'SELECT status,calculation_version FROM match_rating_changes WHERE match_id=?', (match_id,)).fetchone()
        if previous and previous[0] in ('pending', 'confirmed') and previous[1] >= RATING_CALCULATION_VERSION:
            return
        season = int(record.get('season') or 0)
        owner_id = self._match_owner_id(record)
        participants = sorted({p.get('steam_id') for p in record.get('players', [])
                              if self._valid_owner_id(p.get('steam_id'))})
        reason = None
        if record.get('outcome') == 'unknown' or not record.get('outcome'):
            reason = 'Результат матча не подтверждён.'
        elif len(participants) != 2 or owner_id not in participants:
            reason = 'Для снимка нужны два участника 1v1, включая владельца реплея.'
        elif any(p.get('side') for p in record.get('players', [])
                 if p.get('steam_id') in participants) and len({
                     p.get('side') for p in record.get('players', [])
                     if p.get('steam_id') in participants and p.get('side')}) < 2:
            reason = 'Участники матча должны быть на разных сторонах.'
        ended_at = (record.get('played_at_ns') or 0) / 1_000_000_000
        if not reason and (not ended_at or not _game_start(record)):
            reason = 'Неизвестно время начала или конца матча.'
        now = time.time()
        if reason:
            self._set_match_rating_change(match_id, season, owner_id, 'unavailable',
                                          started_at=now, deadline=now, message=reason,
                                          calculation_version=RATING_CALCULATION_VERSION)
            return
        ended_at = min(ended_at, now)
        self._set_match_rating_change(match_id, season, owner_id, 'pending',
                                      started_at=ended_at,
                                      deadline=ended_at + RATING_CONFIRMATION_SECONDS,
                                      calculation_version=RATING_CALCULATION_VERSION,
                                      message='Ждём обновления таблицы Steam.')
        self.rating_wake.set()
        self._reconcile_match_ratings(season, owner_id, since=ended_at)

    def import_file(self, path):
        from forts_replay import header_length, read_replay_winner
        with path.open('rb') as stream:
            prefix = stream.read(17)
            data = prefix + stream.read(header_length(prefix) + 4 - len(prefix))
        winner, outcome = read_replay_winner(path)
        stat = path.stat()
        result = self.add(data, path.name, str(path), winner, outcome,
                          _file_hash(path), stat.st_mtime_ns,
                          started_at=_replay_started_at(path, path.name))
        if result[1]:
            self.commander_sync = None
        return result

    def live_record(self):
        """The ranked replay that was still being written when Next first saw it."""
        with self.lock:
            return dict(self.latest_live) if self.latest_live else None

    def _parsed_archive(self):
        """(records newest first, owner ids, records by file hash and content key).

        Every caller used to json-parse the whole table: on each UI poll, every
        second after a casual game and once per replay at start-up. All writes go
        through this one connection, so its change counter tells when to rebuild.
        Callers hold self.lock and must not modify the records.
        """
        key = self.db.total_changes
        if self._archive is None or self._archive[0] != key:
            records = [json.loads(row[0]) for row in self.db.execute('SELECT data FROM matches')]
            records.sort(key=lambda record: (record.get('played_at_ns') or
                                             int((_match_epoch(record.get('date', '')) or 0) * 1_000_000_000),
                                             record.get('date') or '',
                                             record.get('imported_at') or 0), reverse=True)
            owners = {self._match_owner_id(record) for record in records}
            by_hash = {r['file_hash']: r for r in reversed(records) if r.get('file_hash')}
            by_content = {r['content_key']: r for r in reversed(records) if r.get('content_key')}
            self._archive = (key, records, owners, by_hash, by_content)
        return self._archive[1:]

    def matches(self):
        with self.lock:
            records = self._parsed_archive()[0]
            return [dict(record) for record in records]

    def replay_path(self, match_id):
        """The replay file of an archived match, if it is still on disk."""
        with self.lock:
            row = self.db.execute('SELECT data FROM matches WHERE id=?', (str(match_id),)).fetchone()
        source = json.loads(row[0]).get('source') if row else None
        return Path(source) if source and Path(source).is_file() else None

    def active_season(self):
        return current_season()

    def _owner_rating(self, season):
        steam_id = self.owner_steam_id
        if not steam_id:
            return None
        # Keep the current card anchored to a recorded outcome or live baseline.
        # Steam may alternate between two rows that disagree about earlier games.
        latest = self.db.execute(
            'SELECT m.data,c.started_at,c.status,c.observed_at FROM match_rating_changes c '
            'JOIN matches m ON m.id=c.match_id WHERE c.season=? AND c.steam_id=? '
            'AND c.before_score IS NOT NULL ORDER BY c.started_at DESC LIMIT 1', (season, steam_id)).fetchone()
        anchor = None
        if latest:
            raw, ended, status, observed_at = latest
            if status == 'confirmed':
                anchor = self.db.execute(
                    'SELECT rank,score,observed_at,wins,losses FROM ranking_snapshots '
                    'WHERE season=? AND steam_id=? AND observed_at=?',
                    (season, steam_id, observed_at)).fetchone()
            if not anchor or None in anchor[3:]:
                anchor = self._rating_baseline(json.loads(raw), season, steam_id, ended)
        query = ('SELECT rank,score,total,observed_at,wins,losses FROM ranking_snapshots '
                 'WHERE season=? AND steam_id=? AND rank IS NOT NULL')
        args = (season, steam_id)
        if anchor:
            query += ' AND observed_at>=? AND wins IS NOT NULL AND losses IS NOT NULL'
            args += (anchor[2] - 60,)
        rows = self.db.execute(query + ' ORDER BY observed_at DESC LIMIT 200', args).fetchall()
        if anchor:
            # Only the anchored state and later ones. A won game turns its stake (a loss)
            # back into a win, so the later row may have one loss fewer.
            _, score, _, wins, losses = anchor
            rows = [r for r in rows if counters_advance((wins, losses), (r[4], r[5]))
                    and (r[1] == score or (r[4], r[5]) != (wins, losses))]
        if not rows:
            return None
        # Steam may answer from a stale copy after a newer one: the furthest state wins,
        # its latest look gives the current rank.
        known = [r for r in rows if None not in (r[4], r[5])]
        row = max(known, key=lambda r: (progress((r[4], r[5])), r[3])) if known else rows[0]
        return dict(zip(('rank', 'score', 'total', 'observed_at'), row[:4]))

    def snapshot(self, since=None):
        with self.lock:
            active_season = self.active_season()
            last_owner_rating = self._owner_rating(active_season)
            owner_rank_gap = None
            if self.owner_steam_id:
                row = self.db.execute(
                    'SELECT data FROM leaderboard_gaps WHERE season=? AND steam_id=?',
                    (active_season, self.owner_steam_id)).fetchone()
                if row:
                    owner_rank_gap = json.loads(row[0])
            out = {'revision': str(self.revision), 'watch': dict(self.config), 'status': dict(self.status),
                   'count': self.db.execute('SELECT COUNT(*) FROM matches').fetchone()[0],
                   'language': self.language,
                   'rating_tracking': dict(self.rating_status),
                   'owner_steam_id': self.owner_steam_id,
                   'owner_mode': self.owner_mode, 'accounts': self.accounts(),
                   'hidden_accounts': self.hidden_accounts(),
                   'active_season': active_season,
                   'season_board_known': leaderboard_name(active_season) is not None,
                   'season_end': season_end_date(active_season).isoformat(),
                   'owner_last_rating': last_owner_rating,
                   'owner_rank_gap': owner_rank_gap,
                   'onboarding_complete': bool(self.db.execute(
                       "SELECT value FROM settings WHERE key='onboarding_complete'"
                   ).fetchone())}
            if str(since) != str(self.revision):
                notes = dict(self.db.execute('SELECT match_id, note FROM match_notes'))
                out['matches'] = [self._with_historical_ranks(record, notes.get(record.get('match_id'), ''))
                                  for record in self.matches()]
                out['player_notes'] = dict(self.db.execute('SELECT steam_id, note FROM player_notes'))
            return out

    def set_player_note(self, steam_id, note):
        """Save the player's note about someone; an empty note removes it."""
        if not self._valid_owner_id(steam_id) or not isinstance(note, str):
            raise ValueError('Некорректная заметка об игроке.')
        note = ' '.join(note.split())[:self.NOTE_LIMIT]
        with self.lock:
            if note:
                self.db.execute('INSERT OR REPLACE INTO player_notes VALUES (?,?,?)', (steam_id, note, time.time()))
            else:
                self.db.execute('DELETE FROM player_notes WHERE steam_id=?', (steam_id,))
            self.db.commit()
            self.revision += 1
        return note

    NOTE_LIMIT = 500

    def set_note(self, match_id, note):
        """Save the player's note for an archived match; an empty note removes it."""
        if not isinstance(match_id, str) or not isinstance(note, str):
            raise ValueError('Некорректная заметка.')
        note = ' '.join(note.split())[:self.NOTE_LIMIT]
        with self.lock:
            if not self.db.execute('SELECT 1 FROM matches WHERE id=?', (match_id,)).fetchone():
                raise ValueError('Матч не найден в архиве.')
            if note:
                self.db.execute('INSERT OR REPLACE INTO match_notes VALUES (?,?,?)', (match_id, note, time.time()))
            else:
                self.db.execute('DELETE FROM match_notes WHERE match_id=?', (match_id,))
            self.db.commit()
            self.revision += 1
        return note

    @staticmethod
    def _valid_owner_id(value):
        if not isinstance(value, str) or not re.fullmatch(r'[0-9]{17}', value):
            return False
        try:
            from forts_replay import valid_steam_id
            return valid_steam_id(int(value))
        except (ImportError, ValueError):
            return False

    @classmethod
    def _owner_id_from_folders(cls, folders):
        for folder in folders:
            match = re.search(r'(?:^|[\\/])users[\\/](\d{17})[\\/]replays[\\/]?$', str(folder), re.I)
            if match and cls._valid_owner_id(match[1]):
                return match[1]
        return ''

    @classmethod
    def _match_owner_id(cls, record):
        source = record.get('source')
        source_id = cls._owner_id_from_folders([str(Path(source).parent)]) if source else ''
        participant_ids = {p.get('steam_id') for p in record.get('players', [])
                           if cls._valid_owner_id(p.get('steam_id'))}
        if source_id and source_id in participant_ids:
            return source_id
        recorder = record.get('recorder_client_id')
        if recorder is not None:
            player = next((p for p in record.get('players', [])
                           if str(p.get('client_id')) == str(recorder)), None)
            steam_id = player.get('steam_id') if player else None
            if cls._valid_owner_id(steam_id):
                return steam_id
        return source_id

    def _hidden_ids(self):
        row = self.db.execute("SELECT value FROM settings WHERE key='hidden_accounts'").fetchone()
        try:
            return {sid for sid in json.loads(row[0]) if self._valid_owner_id(sid)} if row else set()
        except (ValueError, TypeError):
            return set()

    def _latest_match_owner_id(self):
        archived = self._parsed_archive()[0]
        if not archived:
            return ''
        hidden = self._hidden_ids()
        records = sorted(archived, key=_game_start, reverse=True)
        fallback = ''
        for record in records:
            owner = self._match_owner_id(record)
            if owner and owner not in hidden:
                source = record.get('source')
                if source and self._owner_id_from_folders([str(Path(source).parent)]) == owner:
                    return owner
                fallback = fallback or owner
        return fallback

    def _folder_owner_id(self):
        hidden = self._hidden_ids()
        for folder in self.config.get('folders', []):
            sid = self._owner_id_from_folders([folder])
            if sid and sid not in hidden:
                return sid
        return ''

    def _sync_owner_to_latest_match(self):
        if self.owner_mode == 'manual':
            return
        owner = self._steam_owner_id or self._latest_match_owner_id()
        if owner in self._hidden_ids():
            owner = self._latest_match_owner_id()
        if not owner or owner == self.owner_steam_id:
            return
        self.owner_steam_id = owner
        self.db.execute("INSERT OR REPLACE INTO settings VALUES ('owner_steam_id',?)", (owner,))
        self.db.commit()
        self.revision += 1

    def sync_steam_owner(self, steam_id):
        if not self._valid_owner_id(steam_id):
            return
        with self.lock:
            if steam_id != self._steam_owner_id:
                self._steam_owner_id = steam_id
                self._sync_owner_to_latest_match()

    def accounts(self):
        with self.lock:
            ids = set(self._parsed_archive()[1])
            ids.update(self._owner_id_from_folders([folder]) for folder in self.config.get('folders', []))
            saved = self.db.execute("SELECT value FROM settings WHERE key='known_accounts'").fetchone()
            if saved:
                try:
                    ids.update(json.loads(saved[0]))
                except (ValueError, TypeError):
                    pass
            ids.add(self.owner_steam_id)
            hidden = self._hidden_ids()
            return sorted(sid for sid in ids if self._valid_owner_id(sid) and sid not in hidden)

    def hidden_accounts(self):
        with self.lock:
            return sorted(self._hidden_ids())

    def hide_account(self, steam_id, hidden=True):
        """Hide an account from the menu and from automatic selection, or bring it back."""
        if not self._valid_owner_id(steam_id) or not isinstance(hidden, bool):
            raise ValueError('Некорректный Steam ID.')
        with self.lock:
            ids = self._hidden_ids()
            if hidden:
                ids.add(steam_id)
            else:
                ids.discard(steam_id)
            self.db.execute("INSERT OR REPLACE INTO settings VALUES ('hidden_accounts',?)", (json.dumps(sorted(ids)),))
            self.db.commit()
            if hidden and steam_id == self.owner_steam_id:
                # The shown archive belonged to the hidden account: fall back to automatic choice.
                self.select_account('auto')
            elif self.owner_mode == 'auto':
                self._sync_owner_to_latest_match()
            self.revision += 1
        return self.owner_steam_id

    def select_account(self, mode, steam_id=''):
        if mode not in ('auto', 'manual') or (mode == 'manual' and not self._valid_owner_id(steam_id)):
            raise ValueError('Укажи корректный Steam ID64 и режим выбора аккаунта.')
        with self.lock:
            known = self.accounts()
            if mode == 'manual':
                known = sorted(set(known) | {steam_id})
                self.owner_steam_id = steam_id
                hidden = self._hidden_ids()
                if steam_id in hidden:
                    hidden.discard(steam_id)
                    self.db.execute("INSERT OR REPLACE INTO settings VALUES ('hidden_accounts',?)", (json.dumps(sorted(hidden)),))
            else:
                fallback = self.owner_steam_id if self.owner_steam_id not in self._hidden_ids() else ''
                steam_owner = self._steam_owner_id if self._steam_owner_id not in self._hidden_ids() else ''
                self.owner_steam_id = (steam_owner or self._latest_match_owner_id() or self._folder_owner_id() or fallback)
            self.owner_mode = mode
            self.db.executemany('INSERT OR REPLACE INTO settings VALUES (?,?)', [
                ('owner_mode', mode), ('owner_steam_id', self.owner_steam_id),
                ('known_accounts', json.dumps(known))])
            self.db.commit()
            self.revision += 1
        return self.owner_steam_id

    def set_owner_id(self, steam_id):
        steam_id = (steam_id or '').strip()
        if steam_id and not self._valid_owner_id(steam_id):
            raise ValueError('Укажи корректный Steam ID64 из 17 цифр.')
        if self.owner_mode == 'manual':
            return self.select_account('manual' if steam_id else 'auto', steam_id)
        with self.lock:
            if steam_id:
                self.db.execute("INSERT OR REPLACE INTO settings VALUES ('owner_steam_id',?)", (steam_id,))
                self.owner_steam_id = steam_id
            else:
                self.db.execute("DELETE FROM settings WHERE key='owner_steam_id'")
                self.owner_steam_id = (self._latest_match_owner_id() or
                                       self._folder_owner_id())
            self.db.commit()
            self.revision += 1
        return self.owner_steam_id

    def set_onboarding_complete(self, complete=True):
        with self.lock:
            if complete:
                self.db.execute(
                    "INSERT OR REPLACE INTO settings VALUES ('onboarding_complete','1')")
            else:
                self.db.execute("DELETE FROM settings WHERE key='onboarding_complete'")
            self.db.commit()
            self.revision += 1

    def set_language(self, language):
        language = (language or '').strip().lower()
        if language not in ('ru', 'en'):
            raise ValueError('Выбери русский или английский язык интерфейса.')
        with self.lock:
            self.db.execute("INSERT OR REPLACE INTO settings VALUES ('language',?)", (language,))
            self.db.commit()
            self.language = language
            self.revision += 1
        return self.language

    def _with_historical_ranks(self, record, note=''):
        stamp = (record.get('replay_started_at') or record.get('match_epoch')
                 or _match_epoch(record.get('date', '')))
        result = dict(record)
        if note:
            result['note'] = note
        found = {}
        season = int(record.get('season') or 0)
        match_id = record.get('match_id')
        for player in record.get('players', []):
            steam_id = player.get('steam_id')
            if not steam_id:
                continue
            direct = self.db.execute(
                'SELECT rank, score, total, observed_at FROM match_ranking_snapshots '
                'WHERE match_id=? AND steam_id=?', (match_id, steam_id)).fetchone()
            if direct:
                found[steam_id] = {'rank': direct[0], 'score': direct[1], 'total': direct[2],
                                   'observed_at': direct[3], 'age_seconds': 0, 'at_match_start': True}
            elif stamp is not None:
                row = self.db.execute(
                    'SELECT rank, score, total, observed_at FROM ranking_snapshots '
                    'WHERE season=? AND steam_id=? AND observed_at<=? AND rank IS NOT NULL '
                    'ORDER BY observed_at DESC LIMIT 1',
                    (season, steam_id, stamp)).fetchone()
                if row:
                    found[steam_id] = {'rank': row[0], 'score': row[1], 'total': row[2],
                                       'observed_at': row[3], 'age_seconds': max(0, stamp - row[3])}
        result['historical_ranks'] = found
        rating = self.db.execute(
            'SELECT steam_id,status,before_rank,before_score,after_rank,after_score,delta,observed_at,message,global_verified,calculation_version '
            'FROM match_rating_changes WHERE match_id=?', (match_id,)).fetchone()
        if rating:
            result['rating_change'] = {
                'steam_id': rating[0], 'status': rating[1], 'before_rank': rating[2],
                'before_score': rating[3], 'after_rank': rating[4], 'after_score': rating[5],
                'delta': rating[6], 'observed_at': rating[7], 'message': rating[8],
            }
            if rating[1] == 'confirmed' and rating[10] < RATING_CALCULATION_VERSION:
                result['rating_change'].update(status='unavailable', delta=None,
                    after_rank=None, after_score=None, message=RATING_UNVERIFIED)
        else:
            result['rating_change'] = {
                'steam_id': None, 'status': 'unavailable', 'delta': None,
                'message': 'Нет подтверждённых снимков рейтинга за этот матч.',
            }
        return result


    def record_ranking_snapshot(self, season: int, leaderboard: dict, tracked_ids=None, next_match_id=None):
        if (leaderboard.get('status') != 'ok' or leaderboard.get('paused')
                or not isinstance(leaderboard.get('players'), dict)):
            return 0
        try:
            observed_at = datetime.fromisoformat(leaderboard['checked_at'].replace('Z', '+00:00')).timestamp()
        except (AttributeError, KeyError, TypeError, ValueError):
            return 0
        entries = leaderboard['players']
        inserted = 0
        with self.lock:
            observed_ids = []
            for steam_id in (tracked_ids if tracked_ids is not None else entries):
                row = entries.get(steam_id) or {}
                rank, score = self._safe_int(row.get('rank')), self._safe_int(row.get('score'))
                if not self._valid_owner_id(steam_id) or not rank or rank < 1 or score is None:
                    continue
                wins, losses = result_counters(row)
                last_match = (row.get('details') or {}).get('last_match') if wins is not None else None
                if type(last_match) is not int:
                    last_match = None
                cursor = self.db.execute(
                    'INSERT OR IGNORE INTO ranking_snapshots '
                    '(season,steam_id,observed_at,rank,score,total,wins,losses,last_match,global_verified) '
                    'VALUES (?,?,?,?,?,?,?,?,?,?)',
                    (int(season), steam_id, observed_at, rank, score, leaderboard.get('total'),
                     wins, losses, last_match, int(bool(row.get('global_verified')))))
                inserted += cursor.rowcount
                if cursor.rowcount or next_match_id:
                    observed_ids.append(steam_id)
            self.db.commit()
            for steam_id in observed_ids:
                self._reconcile_match_ratings(int(season), steam_id, observed_at, next_match_id)
        return inserted

    def _repair_match_ratings(self, directory):
        legacy = self.db.execute(
            "SELECT DISTINCT season,steam_id FROM match_rating_changes WHERE calculation_version<? "
            "AND steam_id IS NOT NULL",
            (RATING_CALCULATION_VERSION,)).fetchall()
        if not legacy:
            return
        # Dossiers kept counters for Steam observations even before history did.
        dossier = directory / 'players.sqlite3'
        if dossier.is_file():
            try:
                with closing(sqlite3.connect(dossier.resolve().as_uri() + '?mode=ro', uri=True)) as archive:
                    for season, steam_id in legacy:
                        rows = archive.execute(
                            "SELECT season,steam_id,observed_at,rank,score,wins,losses FROM ratings "
                            "WHERE season=? AND steam_id=? AND source='steam' AND rank>0 "
                            "AND score IS NOT NULL AND wins>=0 AND losses>=0", (season, steam_id))
                        self.db.executemany(
                            'INSERT INTO ranking_snapshots (season,steam_id,observed_at,rank,score,wins,losses) '
                            'VALUES (?,?,?,?,?,?,?) ON CONFLICT (season,steam_id,observed_at) DO UPDATE '
                            'SET wins=excluded.wins,losses=excluded.losses '
                            'WHERE ranking_snapshots.score=excluded.score AND ranking_snapshots.wins IS NULL', rows)
                self.db.commit()
            except sqlite3.Error:
                self.db.rollback()
                logging.exception('Unable to read archived Steam leaderboard observations')
                return
        for season, steam_id in legacy:
            self._reconcile_match_ratings(season, steam_id, repair=True)

    def _rating_baseline(self, record, season, steam_id, ended_at):
        start = self.db.execute(
            'SELECT rank,score,observed_at FROM match_ranking_snapshots '
            'WHERE match_id=? AND season=? AND steam_id=?', (record['match_id'], season, steam_id)).fetchone()
        if not start or start[1] is None or start[2] >= ended_at:
            return None
        match_start = record.get('replay_started_at') or record.get('live_discovered_at')
        if not match_start or abs(start[2] - match_start) > 60:
            return None
        counter_row = self.db.execute(
            'SELECT wins,losses FROM ranking_snapshots WHERE season=? AND steam_id=? AND score=? '
            'AND observed_at BETWEEN ? AND ? AND wins IS NOT NULL AND losses IS NOT NULL '
            'AND (last_match IS NULL OR last_match < ?) '
            'ORDER BY ABS(observed_at-?), observed_at DESC LIMIT 1',
            (season, steam_id, start[1], start[2] - 60, min(start[2] + 60, ended_at - .001),
             match_start, start[2])).fetchone()
        return (*start, *counter_row) if counter_row else None

    def _reconcile_match_ratings(self, season, steam_id, since=0, next_match_id=None, repair=False):
        """Confirm open games of one player from everything observed so far.

        `since` and `next_match_id` only say what triggered the call; with states
        identified by their win/loss counters, the observation time no longer
        decides which game a score belongs to.
        """
        if not self._valid_owner_id(steam_id):
            return
        changes = {row[0]: row[1:] for row in self.db.execute(
            'SELECT match_id,status,started_at,deadline,calculation_version '
            'FROM match_rating_changes WHERE season=? AND steam_id=?', (season, steam_id)).fetchall()}
        horizon = time.time() - RATING_RECHECK_SECONDS
        open_ids = {match_id for match_id, (status, started, _deadline, version) in changes.items()
                    if (repair and version < RATING_CALCULATION_VERSION)
                    or (status != 'confirmed' and started >= horizon)}
        if not open_ids:
            return
        records = self._parsed_archive()[0]
        games = sorted((r for r in records if r.get('season') == season
                        and self._match_owner_id(r) == steam_id and _game_start(r)), key=_game_start)
        results = self._resolve_game_ratings(season, steam_id, games, changes)
        now = time.time()
        for game in games:
            match_id = game['match_id']
            if match_id not in open_ids:
                continue
            status, started, deadline, version = changes[match_id]
            resolved = results.get(match_id)
            if resolved:
                self._set_match_rating_change(
                    match_id, season, steam_id, 'confirmed',
                    before_rank=resolved['before_rank'], before_score=resolved['before_score'],
                    after_rank=resolved['after_rank'], after_score=resolved['after_score'],
                    delta=resolved['after_score'] - resolved['before_score'],
                    started_at=started, deadline=deadline, observed_at=resolved['observed_at'],
                    global_verified=resolved['global_verified'],
                    calculation_version=RATING_CALCULATION_VERSION,
                    message=f"{resolved['before_score']} → {resolved['after_score']}.")
            elif version < RATING_CALCULATION_VERSION:
                self._set_match_rating_change(
                    match_id, season, steam_id, 'pending' if deadline > now else 'unavailable',
                    started_at=started, deadline=deadline,
                    calculation_version=RATING_CALCULATION_VERSION, message=RATING_UNVERIFIED)

    def _resolve_game_ratings(self, season, steam_id, games, changes):
        """Score change of each finished game, from leaderboard and log observations.

        Forts books the stake as a loss when a ranked game starts and, if the game
        is won, turns it into a win and gives 32 points back. So the entry shows
        N results during and after game N, and N-1 before it, and the wins/losses
        pair names one state of the entry with one score, whenever Next looked:

        * before game N: the newest state with one result less (the most wins);
        * after it: that state plus this game's result.

        The previous game's confirmed result is the strongest anchor; without it
        only states whose creation time is known (Steam's last-match time, or the
        moment the game logged its upload) are trusted to predate the game.
        """
        rows = self.db.execute(
            'SELECT observed_at,rank,score,wins,losses,last_match,global_verified,source FROM ranking_snapshots '
            'WHERE season=? AND steam_id=? AND score IS NOT NULL AND wins IS NOT NULL AND losses IS NOT NULL '
            'ORDER BY observed_at', (season, steam_id)).fetchall()
        states = {}
        for observed_at, rank, score, wins, losses, last_match, verified, source in rows:
            created = last_match if last_match else (observed_at if source == 'log' else None)
            state = states.setdefault((wins, losses), {'created': None, 'observations': []})
            if created is not None and (state['created'] is None or created < state['created']):
                state['created'] = created
            state['observations'].append((observed_at, rank, score, bool(verified)))

        def latest(counters):
            observations = states.get(counters, {}).get('observations') or []
            # Prefer a rank-carrying Steam row; log rows have no rank.
            ranked = [row for row in observations if row[1] is not None]
            return (ranked or observations)[-1] if observations else None

        results = {}
        anchor = None  # counters after the previous game, when known
        previous_end = None
        for game in games:
            match_id = game['match_id']
            start = float(_game_start(game))
            ended = (game.get('played_at_ns') or 0) / 1e9
            owner = next((p for p in game.get('players', []) if p.get('steam_id') == steam_id), {})
            outcome_known = (game.get('outcome') == 'winner' and owner.get('side') and game.get('winner_side')
                             and ended > start)
            threshold = start - STAKE_LEAD_SECONDS
            if previous_end:
                threshold = max(threshold, previous_end + FINAL_UPLOAD_GRACE_SECONDS)
            known = [counters for counters, state in states.items()
                     if state['created'] is not None and state['created'] < threshold]
            before = None
            if known:
                total = max(w + l for w, l in known)
                before = max(((w, l) for w, l in states if w + l == total), key=lambda c: c[0])
            # The previous game's result wins unless a newer state predates this game
            # (a game Next has no replay of happened in between).
            if anchor is not None and (before is None or sum(before) <= sum(anchor)):
                before = anchor
            anchor, previous_end = None, ended or previous_end
            if not outcome_known or before is None:
                continue
            won = owner['side'] == game['winner_side']
            after = (before[0] + won, before[1] + (not won))
            start_row, end_row = latest(before), latest(after)
            if not start_row or not end_row:
                continue
            created = states[after]['created']
            if created is not None and created < start - STAKE_LEAD_SECONDS:
                continue  # an older state, not this game's
            delta = end_row[2] - start_row[2]
            if not (0 <= delta <= 32 if won else -32 <= delta <= 0):
                continue
            results[match_id] = {'before_rank': start_row[1], 'before_score': start_row[2],
                                 'after_rank': end_row[1], 'after_score': end_row[2],
                                 'observed_at': end_row[0], 'global_verified': end_row[3]}
            anchor = after
        return results

    def record_game_upload(self, steam_id, score, extra, wins, losses, observed_at=None):
        """Store the result Forts logged while uploading it (UploadLeaderboardScore).

        The line is read as it is written, so its time is the upload time. Which
        of its two numbers is the leaderboard score is checked against the last
        Steam row; an upload that does not fit is ignored.
        """
        if not self._valid_owner_id(steam_id):
            return False
        observed_at = observed_at or time.time()
        with self.lock:
            # The newest Steam row also names the season the game uploaded to.
            reference = self.db.execute(
                "SELECT season,score,wins,losses FROM ranking_snapshots WHERE steam_id=? "
                "AND score IS NOT NULL AND wins IS NOT NULL AND losses IS NOT NULL AND source IS NULL "
                "AND observed_at BETWEEN ? AND ? ORDER BY observed_at DESC LIMIT 1",
                (steam_id, observed_at - 12 * 3600, observed_at)).fetchone()
            if not reference:
                return False
            season, ref_score, ref_wins, ref_losses = reference
            fitting = {value for value in (score, extra) if abs(value - ref_score) <= 64}
            games = (wins + losses) - (ref_wins + ref_losses)
            if len(fitting) != 1 or wins < ref_wins or not 0 <= games <= 3 or losses < ref_losses - 1:
                logging.info('Ignoring a logged score upload that does not fit the leaderboard: '
                             '%s (%s), %s won, %s lost', score, extra, wins, losses)
                return False
            value = fitting.pop()
            cursor = self.db.execute(
                'INSERT OR IGNORE INTO ranking_snapshots '
                '(season,steam_id,observed_at,rank,score,total,wins,losses,last_match,global_verified,source) '
                "VALUES (?,?,?,NULL,?,NULL,?,?,NULL,0,'log')",
                (season, steam_id, observed_at, value, wins, losses))
            self.db.commit()
            if cursor.rowcount:
                self.revision += 1
                self._reconcile_match_ratings(season, steam_id, observed_at)
            return bool(cursor.rowcount)

    def record_leaderboard_gap(self, season, steam_id, entry, checked_at=None):
        if not steam_id or not isinstance(entry, dict):
            return
        try:
            rank = int(entry['rank'])
            score = int(entry['score'])
            status = entry.get('leader_above_status', 'unavailable')
            above = entry.get('leader_above') or {}
            gap = {
                'rank': rank, 'score': score, 'status': status,
                'leader_above': ({'rank': int(above['rank']), 'score': int(above['score'])}
                                 if status == 'ok' and above.get('rank') is not None and above.get('score') is not None
                                 else None),
                'points_to_overtake': (int(entry['points_to_overtake'])
                                       if status == 'ok' and entry.get('points_to_overtake') is not None
                                       else None),
                'checked_at': checked_at,
                # Scores at places 1/10/20/50/100, for the overview's goals.
                'milestones': {int(rank): int(points) for rank, points in (entry.get('milestones') or {}).items()},
            }
            if status not in ('ok', 'top'):
                gap['status'] = 'unavailable'
        except (KeyError, TypeError, ValueError):
            return
        with self.lock:
            self.db.execute(
                'INSERT OR REPLACE INTO leaderboard_gaps(season,steam_id,data) VALUES (?,?,?)',
                (int(season), steam_id, json.dumps(gap, ensure_ascii=True)))
            self.db.commit()
            self.revision += 1

    def _capture_ratings(self):
        """Refresh ranks for the owner and participants in the latest match."""
        with self.lock:
            rows = list(self._parsed_archive()[0])
            active_season = self.active_season()
        if rows:
            latest = max(rows, key=lambda row: (row.get('played_at_ns') or 0,
                                                row.get('imported_at') or 0))
            ids = sorted({player['steam_id'] for player in latest.get('players', [])
                          if player.get('steam_id')})
        else:
            ids = []
        if self.owner_steam_id:
            ids = sorted(set(ids) | {self.owner_steam_id})
        if not ids:
            return
        if leaderboard_name(active_season) is None:
            with self.lock:
                self.rating_status.update(status='unavailable', message=board_unknown_message(active_season))
            return
        with self.lock:
            self.rating_status.update(status='checking', message=None)
        try:
            from steam_data import rankings
            for start in range(0, len(ids), 64):
                if self.stop_event.is_set():
                    return
                result = rankings(active_season, ids[start:start + 64])
                self.record_ranking_snapshot(active_season, result, ids[start:start + 64])
                if result.get('status') != 'ok':
                    raise RuntimeError(result.get('message') or 'Steam не вернул таблицу рейтинга.')
            with self.lock:
                self.rating_status.update(last_checked=datetime.now(timezone.utc).isoformat(),
                                          status='ok', message=None)
        except Exception as exc:
            with self.lock:
                self.rating_status.update(last_checked=datetime.now(timezone.utc).isoformat(),
                                          status='error', message=str(exc))

    def _capture_live_match_ratings(self):
        """Save real score rows, retrying incomplete responses on the next tick."""
        from game_process import forts_running
        from steam_data import rankings
        if not forts_running():
            return
        with self.lock:
            pending = list(self.live_rating_pending.items())
        for match_id, (season, ids) in pending:
            if self.stop_event.is_set():
                return
            with self.lock:
                raw = self.db.execute('SELECT data FROM matches WHERE id=?', (match_id,)).fetchone()
                if not raw:
                    self.live_rating_pending.pop(match_id, None)
                    continue
                record = json.loads(raw[0])
                owner_id = self._match_owner_id(record)
                existing = self.db.execute(
                    'SELECT score FROM match_ranking_snapshots WHERE match_id=? AND steam_id=?',
                    (match_id, owner_id)).fetchone()
                captured = {row[0] for row in self.db.execute(
                    'SELECT steam_id FROM match_ranking_snapshots WHERE match_id=? AND score IS NOT NULL',
                    (match_id,)).fetchall()}
                finished = record.get('outcome') not in (None, 'unknown')
                if set(ids) <= captured or (finished and existing and existing[0] is not None):
                    self.live_rating_pending.pop(match_id, None)
                    if finished:
                        self._queue_finished_match_rating(match_id, record)
                    continue
                # Never label a fresh post-game score as the game's baseline.
                if record.get('outcome') not in (None, 'unknown'):
                    actual_start = record.get('replay_started_at') or record.get('live_discovered_at')
                    old = self.db.execute(
                        'SELECT rank,score,total,observed_at FROM ranking_snapshots '
                        'WHERE season=? AND steam_id=? AND observed_at<=? AND observed_at>=? '
                        'AND score IS NOT NULL ORDER BY observed_at DESC LIMIT 1',
                        (season, owner_id, actual_start, actual_start - 60)).fetchone()
                    if old:
                        self.db.execute(
                            'INSERT OR REPLACE INTO match_ranking_snapshots '
                            '(match_id,season,steam_id,observed_at,rank,score,total) VALUES (?,?,?,?,?,?,?)',
                            (match_id, season, owner_id, old[3], old[0], old[1], old[2]))
                        self.db.commit()
                    self.live_rating_pending.pop(match_id, None)
                    self._queue_finished_match_rating(match_id, record)
                    continue
                newer = any(
                    other.get('match_id') != match_id and
                    float(other.get('live_discovered_at') or 0) >
                    float(record.get('live_discovered_at') or 0)
                    for other in self._parsed_archive()[0])
                if newer:
                    self.live_rating_pending.pop(match_id, None)
                    continue
                started = float(record.get('replay_started_at') or record.get('live_discovered_at') or 0)
                if leaderboard_name(season) is None or (
                        started and time.time() - started > LIVE_BASELINE_WINDOW_SECONDS):
                    # Too late (or impossible) to read the score the game started from.
                    self.live_rating_pending.pop(match_id, None)
                    continue
                self.rating_status.update(status='checking', message='Сохраняем рейтинг участников нового матча…')
            try:
                result = rankings(season, ids, force=True)
                if result.get('status') != 'ok' or result.get('paused'):
                    with self.lock:
                        self.rating_status.update(
                            status='paused' if result.get('paused') else 'error',
                            message=result.get('message') or 'Steam не вернул таблицу рейтинга. Повторим через несколько секунд.')
                    continue
                checked_at = result.get('checked_at')
                try:
                    observed_at = datetime.fromisoformat(checked_at.replace('Z', '+00:00')).timestamp()
                except (AttributeError, TypeError, ValueError):
                    continue
                players = result.get('players') or {}
                with self.lock:
                    current_raw = self.db.execute('SELECT data FROM matches WHERE id=?', (match_id,)).fetchone()
                    current_record = json.loads(current_raw[0]) if current_raw else record
                    ended = (current_record.get('played_at_ns') or 0) / 1e9
                    unfinished = current_record.get('outcome') in (None, 'unknown')
                    can_save = ((unfinished and not (started and observed_at - started > LIVE_BASELINE_WINDOW_SECONDS))
                                or (not unfinished and ended and observed_at < ended))
                    if can_save:
                        for steam_id in ids:
                            entry = players.get(steam_id) or {}
                            rank, score = self._safe_int(entry.get('rank')), self._safe_int(entry.get('score'))
                            if rank is None or rank < 1 or score is None:
                                continue
                            self.db.execute(
                                'INSERT INTO match_ranking_snapshots '
                                '(match_id,season,steam_id,observed_at,rank,score,total,global_verified) VALUES (?,?,?,?,?,?,?,?) '
                                'ON CONFLICT(match_id,steam_id) DO UPDATE SET '
                                'observed_at=excluded.observed_at,rank=excluded.rank,score=excluded.score,'
                                'total=excluded.total,global_verified=excluded.global_verified '
                                'WHERE match_ranking_snapshots.score IS NULL',
                                (match_id, season, steam_id, observed_at, rank, score, result.get('total'),
                                 int(bool(entry.get('global_verified')))))
                        self.db.commit()
                        self.revision += 1
                        captured = {row[0] for row in self.db.execute(
                            'SELECT steam_id FROM match_ranking_snapshots WHERE match_id=? AND score IS NOT NULL',
                            (match_id,)).fetchall()}
                        if set(ids) <= captured:
                            self.live_rating_pending.pop(match_id, None)
                    # Saving the next baseline may also resolve a previous game.
                    self.record_ranking_snapshot(season, result, ids, next_match_id=match_id)
                    if current_record.get('outcome') not in (None, 'unknown'):
                        self._queue_finished_match_rating(match_id, current_record)
                    self.rating_status.update(last_checked=datetime.now(timezone.utc).isoformat(),
                                              status='ok', message=None)
            except Exception as exc:
                with self.lock:
                    self.rating_status.update(status='error', message=str(exc))

    def _capture_finished_match_ratings(self):
        """One fresh lookup per season; the scheduler retries every five seconds."""
        from game_process import forts_running
        from steam_data import rankings
        if not forts_running() or self.stop_event.is_set():
            return
        with self.lock:
            pending = self.db.execute(
                "SELECT match_id,season,steam_id,before_rank,before_score,started_at,deadline "
                "FROM match_rating_changes WHERE status='pending' "
                "OR (status='confirmed' AND delta=0 AND calculation_version>=2 AND deadline>?) "
                "ORDER BY started_at", (time.time(),)).fetchall()
        groups = {}
        now = time.time()
        for row in pending:
            match_id, season, owner_id, before_rank, before_score, started_at, deadline = row
            if leaderboard_name(season) is None:
                self._finish_rating_unavailable(row, board_unknown_message(season))
                continue
            if now >= deadline:
                self._finish_rating_unavailable(row, RATING_UNVERIFIED)
                continue
            fresh = now - started_at < RATING_SLOW_POLL_AFTER_SECONDS
            if not fresh and time.monotonic() - self.finished_checked.get(season, 0) < RATING_SLOW_POLL_SECONDS:
                continue
            if self._valid_owner_id(owner_id):
                groups.setdefault(season, set()).add(owner_id)
        for season, owner_ids in groups.items():
            if self.stop_event.is_set():
                return
            try:
                self.finished_checked[season] = time.monotonic()
                result = rankings(season, sorted(owner_ids), force=True)
                if result.get('status') == 'ok' and not result.get('paused'):
                    self.record_ranking_snapshot(season, result, owner_ids)
                    with self.lock:
                        self.rating_status.update(last_checked=result.get('checked_at'), status='ok', message=None)
            except Exception as exc:
                with self.lock:
                    self.rating_status.update(status='error', message=str(exc))

    @staticmethod
    def _safe_int(value):
        try:
            return int(value) if value is not None else None
        except (TypeError, ValueError):
            return None

    def _finish_rating_unavailable(self, row, message):
        match_id, season, owner_id, before_rank, before_score, started_at, deadline = row
        with self.lock:
            current = self.db.execute(
                'SELECT status FROM match_rating_changes WHERE match_id=?', (match_id,)
            ).fetchone()
            if current and current[0] == 'pending':
                self._set_match_rating_change(
                    match_id, season, owner_id, 'unavailable', before_rank=before_rank,
                    before_score=before_score, started_at=started_at, deadline=deadline,
                    calculation_version=RATING_CALCULATION_VERSION, message=message)

    def configure(self, enabled, folders):
        if not isinstance(enabled, bool) or not isinstance(folders, list) or len(folders) > 12:
            raise ValueError('Некорректные настройки папок.')
        clean = []
        for folder in folders:
            if not isinstance(folder, str) or not folder.strip():
                raise ValueError('Укажи полный путь к папке реплеев.')
            p = Path(folder).expanduser()
            if not p.is_absolute() or not p.is_dir():
                raise ValueError(f'Папка не найдена: {folder}')
            clean.append(str(p.resolve()))
        config = {'enabled': enabled, 'folders': list(dict.fromkeys(clean))}
        with self.lock:
            self.config = config
            self.db.execute("INSERT OR REPLACE INTO settings VALUES ('watch',?)", (json.dumps(config),))
            explicit_owner = self.db.execute("SELECT value FROM settings WHERE key='owner_steam_id'").fetchone()
            latest_owner = self._latest_match_owner_id()
            if self.owner_mode == 'auto':
                self.owner_steam_id = (latest_owner or
                                       (explicit_owner[0] if explicit_owner and self._valid_owner_id(explicit_owner[0]) else
                                        self._owner_id_from_folders(clean)))
            if self.owner_mode == 'auto' and latest_owner and (not explicit_owner or explicit_owner[0] != latest_owner):
                self.db.execute("INSERT OR REPLACE INTO settings VALUES ('owner_steam_id',?)", (latest_owner,))
            self.db.commit()
            self.revision += 1

    def encounters(self, own_id, opponent_id, exclude=None):
        found = []
        for match in self.matches():
            own = next((p for p in match['players'] if p['steam_id'] == own_id), None)
            other = next((p for p in match['players'] if p['steam_id'] == opponent_id), None)
            if own and other and own['side'] and other['side'] and own['side'] != other['side']:
                found.append({'match_id': match['match_id'], 'date': match['date'], 'map': match['map'],
                              'file': match['file'], 'name': other['name'], 'season': match.get('season'),
                              'winner_side': match.get('winner_side'), 'outcome': match.get('outcome'),
                              'own_side': own.get('side')})
        return {'total': len(found), 'matches': [m for m in found if m['match_id'] != exclude]}

    def sync_commander_log(self, folder: str):
        user_dir = Path(folder).parent
        # Forts also copies its session log into desync reports. Those copies
        # can recover commanders after the live log.txt has been overwritten.
        logs = sorted(user_dir.glob('desyncs/**/*Log*.txt')) + [user_dir / 'log.txt']
        commanders = {}
        for log in logs:
            key = str(log)
            reader = self.log_readers.get(key)
            if reader is None:
                reader = self.log_readers[key] = CommanderLog(log)
            try:
                reader.update()
            except OSError:
                continue
            commanders.update(reader.matches)
        # The archive is only revisited when a log named a new game or the archive changed.
        signature = (folder, len(commanders), self.revision)
        if not commanders or signature == self.commander_sync:
            return
        with self.lock:
            for match_id, raw in self.db.execute('SELECT id, data FROM matches').fetchall():
                record = json.loads(raw)
                source = record.get('source')
                if not source or Path(source).parent != Path(folder):
                    continue
                chosen = commanders.get(record.get('file', '').casefold())
                if chosen and chosen != record.get('commanders'):
                    record['commanders'] = chosen
                    self.db.execute('UPDATE matches SET data=? WHERE id=?',
                                    (json.dumps(record, ensure_ascii=True), match_id))
                    self.revision += 1
            self.db.commit()
            self.commander_sync = (folder, len(commanders), self.revision)

    def scan_once(self):
        from replay_files import folder_replays
        with self.lock:
            config = dict(self.config)
        if not config['enabled']:
            return
        folder_errors, replay_errors, checked = [], [], 0
        with self.lock:
            self.status['scanning'] = True
        active = set()
        for folder in config['folders']:
            directory = Path(folder)
            if not directory.is_dir():
                folder_errors.append(f'Папка недоступна: {folder}')
                continue
            try:
                listing = folder_replays(directory)
            except OSError as exc:
                folder_errors.append(str(exc))
                continue
            for path, listed in listing:
                if self.stop_event.is_set():
                    break
                key = str(path)
                active.add(key)
                if not is_ranked_replay(path.name):
                    self.seen[key] = None
                    continue
                try:
                    # An imported replay that the listing shows unchanged needs no stat call:
                    # with thousands of replays that call was most of every scan.
                    quick = (listed.st_size, listed.st_mtime_ns)
                    if key in self.header_seen and quick in (self.seen.get(key), self.imported.get(key)):
                        self.seen[key] = quick
                        checked += 1
                        continue
                    stat = path.stat()
                    fingerprint = (stat.st_size, stat.st_mtime_ns)
                    checked += 1
                    # A Forts replay header is written near game start; the body
                    # keeps growing until the match ends. Parse that fixed-size
                    # header immediately instead of waiting for the whole replay
                    # file to become stable.
                    if key not in self.header_seen:
                        from forts_replay import header_length
                        with path.open('rb') as stream:
                            prefix = stream.read(17)
                            length = header_length(prefix)
                            if stat.st_size >= length + 4:
                                header = prefix + stream.read(length + 4 - len(prefix))
                            else:
                                header = None
                        if header is not None:
                            self.header_seen.add(key)
                            if abs(time.time() - stat.st_mtime) <= 30:
                                self.add(header, path.name, str(path), outcome='unknown',
                                         played_at_ns=stat.st_mtime_ns, live=True,
                                         started_at=stat.st_ctime)
                    if self.seen.get(key) == fingerprint:
                        continue
                    if self.imported.get(key) == fingerprint:
                        # Imported by an earlier run and unchanged since: no hash, no re-read.
                        self.seen[key] = fingerprint
                        continue
                    # Wait for the same size/mtime across two scans. A replay may
                    # still be being written when it first appears in the folder.
                    pending = self.pending.get(key)
                    if not pending or pending != fingerprint:
                        self.pending[key] = fingerprint
                        continue
                    if stat.st_size < 17:
                        continue
                    from replay_files import _closed_to_writers
                    if not _closed_to_writers(path):
                        # Forts is still writing this replay (a pause in the game, not its end).
                        continue
                    self.import_file(path)
                    after = path.stat()
                    if (after.st_size, after.st_mtime_ns) == fingerprint:
                        self.seen[key] = fingerprint
                        with self.lock:
                            self.db.execute('INSERT OR REPLACE INTO imported_files VALUES (?,?,?)', (key, *fingerprint))
                            self.db.commit()
                        self.imported[key] = fingerprint
                except (OSError, ValueError) as exc:
                    # Retry on later scans, including files completed in place.
                    if len(replay_errors) < 5:
                        replay_errors.append(f'{path.name}: {exc}')
        self.pending = {k: v for k, v in self.pending.items() if k in active}
        self.seen = {k: v for k, v in self.seen.items() if k in active}
        self.header_seen.intersection_update(active)
        for folder in config['folders']:
            self.sync_commander_log(folder)
        with self.lock:
            self.status = {'scanning': False, 'checked': checked,
                           'errors': (folder_errors + replay_errors)[:5],
                           'folder_errors': folder_errors, 'replay_errors': replay_errors,
                           'last_scan': time.time()}

    def start(self):
        def run():
            while not self.stop_event.is_set():
                try:
                    self.scan_once()
                except Exception as exc:
                    with self.lock:
                        self.status.update(scanning=False, errors=[str(exc)],
                                           folder_errors=[], replay_errors=[])
                self.stop_event.wait(1)
        self.thread = threading.Thread(target=run, name='replay-watcher', daemon=True)
        self.thread.start()

        def collect_ratings():
            from game_process import forts_running
            from ranking_seasons import refresh_steam_season
            last_regular_check = 0
            while not self.stop_event.is_set():
                self.rating_wake.wait(RATING_CONFIRMATION_INTERVAL_SECONDS)
                self.rating_wake.clear()
                if self.stop_event.is_set():
                    break
                if not forts_running():
                    with self.lock:
                        self.rating_status.update(status='paused', message='Forts закрыта. Проверка рейтинга приостановлена.')
                    last_regular_check = 0
                    continue
                try:
                    self._capture_live_match_ratings()
                    refresh_steam_season()
                    self._capture_finished_match_ratings()
                    if not self.stop_event.is_set() and time.monotonic() - last_regular_check >= 60:
                        last_regular_check = time.monotonic()
                        self._capture_ratings()
                except Exception as exc:
                    # One bad record or Steam reply must not stop rating tracking until restart.
                    logging.exception('Rating tracking failed')
                    with self.lock:
                        self.rating_status.update(status='error', message=str(exc) or type(exc).__name__)
        self.rating_thread = threading.Thread(target=collect_ratings, name='rating-history', daemon=True)
        self.rating_wake.set()
        self.rating_thread.start()

    def close(self):
        self.stop_event.set()
        self.rating_wake.set()
        if self.thread:
            self.thread.join(timeout=10)
        if self.rating_thread:
            self.rating_thread.join(timeout=25)
        with self.lock:
            self.db.close()
