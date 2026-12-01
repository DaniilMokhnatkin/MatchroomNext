"""Background, read-only ranked activity monitor independent of replay capture."""
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
import logging
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time

from game_process import forts_running
from ranked_scores import counters_advance, result_counters
from ranking_seasons import current_season

POLL_SECONDS = 30
PRESENCE_SECONDS = 25  # One public lookup per cycle; native rank and presence have their own poll.
FRESH_SECONDS = 120
RECENT_SECONDS = 600
TIER_ORDER = {'fpl': 0, 'top20': 1, 'top80': 2, 'current': 3, 'watched': 4}


def danger_tier(player, current_top=False):
    """One primary tier per account; keep every original qualification."""
    if player.get('fpl'):
        return 'fpl'
    ranks = [s['rank'] for s in player.get('seasons', [])
             if s.get('season') in (40, 41, 42, 43) and type(s.get('rank')) is int]
    if any(1 <= rank <= 20 for rank in ranks):
        return 'top20'
    if any(21 <= rank <= 80 for rank in ranks):
        return 'top80'
    return 'current' if current_top else 'watched'


def notification_eligible(player):
    """Only alert for players who reached a top-20 place historically or currently."""
    if player.get('current_top'):
        return True
    return any(s.get('season') in (40, 41, 42, 43) and type(s.get('rank')) is int
               and 1 <= s['rank'] <= 20 for s in player.get('seasons', []))


def native_sample(season, ids):
    from steam_data import _native_lock
    with _native_lock:
        if not forts_running(refresh=True):
            return {'status': 'paused'}
        from steam_service import native
        return native.call('radar', [season, *ids], timeout=30)


class RankedRadar:
    def __init__(self, directory, owner_getter=lambda: ''):
        self.lock = threading.RLock()
        self.stop = threading.Event()
        self.wake = threading.Event()
        self.owner_getter = owner_getter
        self.db = sqlite3.connect(Path(directory) / 'ranked_radar.sqlite3', check_same_thread=False)
        self.db.execute('PRAGMA journal_mode=WAL')
        self.db.execute('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value INTEGER NOT NULL)')
        self.db.execute('''CREATE TABLE IF NOT EXISTS samples (
            season INTEGER, steam_id TEXT, rank INTEGER, score INTEGER, name TEXT,
            was_top INTEGER NOT NULL, observed_at REAL, PRIMARY KEY(season, steam_id))''')
        self.db.execute('''CREATE TABLE IF NOT EXISTS events (
            id INTEGER PRIMARY KEY, season INTEGER, steam_id TEXT, before_score INTEGER,
            score INTEGER, before_rank INTEGER, rank INTEGER, detected_at REAL, since REAL,
            verified INTEGER NOT NULL DEFAULT 0)''')
        if 'verified' not in {r[1] for r in self.db.execute('PRAGMA table_info(events)')}:
            self.db.execute('ALTER TABLE events ADD COLUMN verified INTEGER NOT NULL DEFAULT 0')
        settings = dict(self.db.execute('SELECT key,value FROM settings'))
        self.enabled = bool(settings.get('enabled', 1))
        # Windows notifications are opt-in (Settings → Notifications).
        self.notify = bool(settings.get('notify', 0))
        self.notifier = None
        # Optional sink for every Steam board read (player dossiers keep the rows).
        self.board_sink = None
        self.lobby_snapshot = lambda: {}
        seed = json.loads(Path(__file__).with_name('ranked_watchlist.json').read_text(encoding='utf-8'))
        self.roster = {p['steam_id']: p for p in seed['players']}
        self.sources = seed['sources']
        self.roster_updated_at = seed.get('fetched_at')
        self.season = current_season()
        self.top = []
        self.top_checked_at = None
        self._baseline = {}
        self._friends = {}
        self._public = {}
        self._alert_levels = {}
        self._notification = None
        self.checked_at = None
        self.attempted_at = None
        self.status = 'checking' if self.enabled else 'disabled'
        self.message = ''
        self.threads = []

    def configure(self, enabled, notify):
        if not isinstance(enabled, bool) or not isinstance(notify, bool):
            raise ValueError('Некорректная настройка радара.')
        with self.lock:
            changed = enabled != self.enabled
            self.enabled, self.notify = enabled, notify
            self.db.executemany('INSERT OR REPLACE INTO settings VALUES (?,?)',
                                [('enabled', int(enabled)), ('notify', int(notify))])
            self.db.commit()
            if changed:
                self._reset_activity()
                self.status = 'checking' if enabled else 'disabled'
            elif not notify:
                self._notification = None
                self._alert_levels.clear()
        self.wake.set()

    def _reset_activity(self):
        self._baseline.clear()
        self._friends.clear()
        self._public.clear()
        self._alert_levels.clear()
        self._notification = None
        self.top = []
        self.top_checked_at = None

    def next_presence_id(self):
        """Rotate the roster, skipping players already confirmed by Steamworks."""
        with self.lock:
            ids = self.request_ids()
            now = time.time()
            start = getattr(self, '_presence_cursor', 0)
            for offset in range(len(ids)):
                index = (start + offset) % len(ids)
                sid = ids[index]
                friend = self._friends.get(sid, {})
                if friend.get('in_forts') is True and 0 <= now - friend['checked_at'] <= FRESH_SECONDS:
                    continue
                self._presence_cursor = index + 1
                return sid
        return None

    def request_ids(self):
        with self.lock:
            current_ids = [row[0] for row in self.db.execute(
                'SELECT steam_id FROM samples WHERE season=? AND was_top=1 ORDER BY observed_at DESC LIMIT 200',
                (current_season(),))]
            return sorted(set(self.roster) | set(current_ids))

    @staticmethod
    def _valid_row(sid, row):
        return (isinstance(sid, str) and len(sid) == 17 and sid.isascii() and sid.isdigit()
                and isinstance(row, dict) and type(row.get('rank')) is int and row['rank'] > 0
                and type(row.get('score')) is int)

    def ingest_sample(self, value, now=None):
        now = time.time() if now is None else now
        with self.lock:
            if not self.enabled or self.stop.is_set():
                return
            self.attempted_at = now
            if value.get('status') != 'ok':
                self.status = value.get('status', 'unavailable')
                self.message = value.get('message', '')
                self._baseline.clear()
                self._friends.clear()
                self.top = []
                self.top_checked_at = None
                if self.status == 'paused':
                    self._reset_activity()
                return
            season = value.get('season')
            if type(season) is not int or not 1 <= season <= 999:
                self.status = 'unavailable'
                return
            if season != self.season:
                self.season = season
                self._reset_activity()
                self.checked_at = None
            self._friends = {sid: dict(row, checked_at=now) for sid, row in value.get('presence', {}).items()
                             if sid in set(self.roster) | set(value.get('players', {})) and isinstance(row, dict)}
            board_ok = value.get('leaderboard_status') == 'ok'
            top_ok = value.get('top_status') == 'ok'
            if board_ok or top_ok or self._friends:
                self.checked_at = now
            self.status = 'ok' if board_ok and top_ok else 'partial'
            self.message = ''
            self._ingest_board(value, season, now, top_ok)
            self._update_notification(now)

    def _ingest_board(self, value, season, now, top_ok):
        players = {sid: row for sid, row in value.get('players', {}).items() if self._valid_row(sid, row)}
        top_ids = {row['steam_id'] for row in value.get('top', [])} if top_ok else set()
        old_top = {p['steam_id'] for p in self.top}
        next_baseline, accepted, top = {}, {}, []
        for sid, row in players.items():
            previous = self._baseline.get(sid)
            before, after = result_counters(previous or {}), result_counters(row)
            continuous = previous and 0 < now - previous['observed_at'] <= FRESH_SECONDS
            if previous and None not in before and (None in after or not counters_advance(before, after)):
                next_baseline[sid] = previous
                continue
            if (continuous and counters_advance(before, after) and after != before
                    and row['score'] != previous['score']):
                self.db.execute('''INSERT INTO events
                    (season,steam_id,before_score,score,before_rank,rank,detected_at,since,verified)
                    VALUES (?,?,?,?,?,?,?,?,1)''', (season, sid, previous['score'], row['score'],
                    previous['rank'], row['rank'], now, previous['observed_at']))
            old = self.db.execute('SELECT name,was_top FROM samples WHERE season=? AND steam_id=?',
                                  (season, sid)).fetchone()
            name = row.get('name') or (old[0] if old else None) or self.roster.get(sid, {}).get('name') or sid
            was_top = int(sid in top_ids or bool(old and old[1]))
            self.db.execute('INSERT OR REPLACE INTO samples VALUES (?,?,?,?,?,?,?)',
                            (season, sid, row['rank'], row['score'], name, was_top, now))
            next_baseline[sid] = dict(row, observed_at=now)
            accepted[sid] = row
            if sid in top_ids:
                top.append(dict(row, steam_id=sid, rank_change=previous['rank'] - row['rank'] if continuous else None,
                                new_entry=bool(old_top and sid not in old_top)))
        self._baseline = next_baseline
        complete = top_ok and len(top) == len(top_ids)
        self.top = sorted(top, key=lambda row: row['rank']) if complete else []
        self.top_checked_at = now if complete else None
        if top_ok and not complete:
            self.status = 'partial'
        self.db.execute('DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY id DESC LIMIT 1000)')
        self.db.commit()
        if self.board_sink and accepted:
            try:
                self.board_sink(season, accepted, observed_at=now)
            except Exception:
                logging.exception('Board sink failed')

    def ingest_profiles(self, profiles, now=None):
        now = time.time() if now is None else now
        with self.lock:
            if not self.enabled or self.stop.is_set():
                return
            # Publish completed profiles immediately: a larger roster must not
            # age early responses while waiting for the entire HTTP batch.
            self._public.update({sid: dict(row, checked_at=row.get('presence_checked_at', now))
                                 for sid, row in profiles.items()})
            self._update_notification(now)

    def _players(self, now, top):
        current = {row[0]: {'rank': row[1], 'score': row[2], 'name': row[3], 'was_top': bool(row[4]),
                            'rating_checked_at': row[5]} for row in self.db.execute(
            'SELECT steam_id,rank,score,name,was_top,observed_at FROM samples WHERE season=?', (self.season,))}
        ids = set(self.roster) | {sid for sid, row in current.items() if row['was_top']}
        lobby_state = self.lobby_snapshot()
        queued = {row.get('owner_id') for row in lobby_state.get('lobbies', [])
                  if row.get('ranked') is True and row.get('in_progress') is False
                  and row.get('players') == 1 and row.get('max_players') == 2
                  and row.get('season') in (None, self.season) and row.get('password') is False
                  } if lobby_state.get('game_running') and lobby_state.get('fresh') else set()
        top_ids = {p['steam_id'] for p in top}
        # When each player last finished a ranked game the radar saw (any time this season).
        last_seen = dict(self.db.execute('SELECT steam_id, MAX(detected_at) FROM events WHERE season=? AND verified=1 '
                                         'GROUP BY steam_id', (self.season,)))
        latest = {}
        for event in self.db.execute('''SELECT id,steam_id,before_score,score,before_rank,rank,detected_at,since
                                        FROM events WHERE season=? AND verified=1
                                        AND detected_at BETWEEN ? AND ? ORDER BY id DESC''',
                                     (self.season, now - RECENT_SECONDS, now)):
            latest.setdefault(event[1], {'id': event[0], 'before_score': event[2], 'score': event[3],
                'delta': event[3] - event[2], 'before_rank': event[4], 'rank': event[5],
                'detected_at': event[6], 'since': event[7]})
        rows = []
        for sid in ids:
            seed, rating = self.roster.get(sid, {}), current.get(sid, {})
            current_top = sid in top_ids
            public, friend = self._public.get(sid, {}), self._friends.get(sid, {})
            public_fresh = 0 <= now - public.get('checked_at', 0) <= FRESH_SECONDS
            friend_fresh = 0 <= now - friend.get('checked_at', 0) <= FRESH_SECONDS
            queue = sid in queued or bool(friend_fresh and friend.get('in_forts') is True
                                          and friend.get('searching_ranked') is True)
            playing = queue or (public_fresh and public.get('in_forts') is True) or (
                friend_fresh and friend.get('in_forts') is True)
            recent = latest.get(sid)
            evidence = 'queue' if queue else 'recent' if recent else 'playing' if playing else 'unknown'
            rating_fresh = 0 <= now - rating.get('rating_checked_at', 0) <= FRESH_SECONDS
            rows.append({'steam_id': sid, 'name': public.get('name') or rating.get('name') or seed.get('name') or sid,
                         'seasons': seed.get('seasons', []), 'fpl': seed.get('fpl', []),
                         'tier': danger_tier(seed, current_top),
                         'rank': rating.get('rank') if rating_fresh else None,
                         'score': rating.get('score') if rating_fresh else None,
                         'rating_checked_at': rating.get('rating_checked_at'), 'current_top': current_top, 'in_forts': playing,
                         'evidence': evidence, 'recent_change': recent, 'last_active_at': last_seen.get(sid)})
        order = {'queue': 0, 'recent': 1, 'playing': 2, 'unknown': 3}
        return sorted(rows, key=lambda row: (TIER_ORDER[row['tier']], order[row['evidence']],
                                            row['rank'] or 999999, row['name'].casefold(), row['steam_id']))

    def _update_notification(self, now):
        if not self.notify:
            self._notification = None
            return
        owner = self.owner_getter()
        levels = {'queue': 3, 'recent': 2, 'playing': 1, 'unknown': 0}
        alerts = [p for p in self._players(now, self._current_top(now)) if p['steam_id'] != owner and levels[p['evidence']]
                  and notification_eligible(p)]
        changes = [p for p in alerts if levels[p['evidence']] > self._alert_levels.get(p['steam_id'], 0)]
        self._alert_levels = {p['steam_id']: levels[p['evidence']] for p in alerts}
        if changes:
            # The strongest evidence wins; rows are already ordered by tier.
            first = max(changes, key=lambda p: levels[p['evidence']])
            evidence = first['evidence']
            changes = [p for p in changes if p['evidence'] == evidence and p['tier'] == first['tier']]
            names = ', '.join(p['name'] for p in changes[:3])
            ru = {'queue': 'Подтверждён поиск рейтинга', 'recent': 'Замечено изменение рейтинговых очков',
                  'playing': 'Топ-игроки сейчас в Forts'}[evidence]
            en = {'queue': 'Ranked search confirmed', 'recent': 'Ranked score changes detected',
                  'playing': 'Top players are in Forts'}[evidence]
            tier_ru = {'fpl': 'FPL · очень высокая опасность', 'top20': 'Топ-20 · высокая опасность',
                       'top80': 'Топ-80 · повышенная опасность', 'current': 'Топ текущего сезона'}[first['tier']]
            tier_en = {'fpl': 'FPL · very high danger', 'top20': 'Top 20 · high danger',
                       'top80': 'Top 80 · elevated danger', 'current': 'Current-season top'}[first['tier']]
            key = hashlib.sha256(f'{now}|{names}|{evidence}'.encode()).hexdigest()[:20]
            self._notification = {'id': key, 'created_at': now, 'title_ru': 'Осторожно с рейтингом',
                                  'title_en': 'Ranked activity warning', 'body_ru': f'{ru}: {names}.',
                                  'body_en': f'{tier_en}. {en}: {names}.', 'tier': first['tier'],
                                  'evidence': evidence, 'names': [p['name'] for p in changes],
                                  'steam_ids': [p['steam_id'] for p in changes]}
            self._notification['body_ru'] = f'{tier_ru}. {ru}: {names}.'
            if self.notifier:
                self.notifier.radar_alert(self._notification)

    def _current_top(self, now):
        return self.top if self.top_checked_at is not None and 0 <= now - self.top_checked_at <= FRESH_SECONDS else []

    def snapshot(self, owner_id='', now=None):
        now = time.time() if now is None else now
        running = forts_running()
        with self.lock:
            status = self.status if self.enabled and running else 'paused' if self.enabled else 'disabled'
            inactive = status in ('paused', 'disabled')
            top = [] if inactive else self._current_top(now)
            players = self._players(now, top)
            if inactive:
                players = [dict(p, evidence='unknown', in_forts=False, recent_change=None, rank=None, score=None)
                           for p in players]
            alerts = [p for p in players if p['steam_id'] != owner_id and p['evidence'] != 'unknown']
            level = ('queue' if any(p['evidence'] == 'queue' for p in alerts) else
                     'recent' if any(p['evidence'] == 'recent' for p in alerts) else
                     'playing' if alerts else 'unknown') if status not in ('paused', 'disabled') else 'unknown'
            danger = min((p['tier'] for p in alerts), key=TIER_ORDER.get) if alerts and level != 'unknown' else None
            tiers = [{'id': tier, 'count': sum(p['tier'] == tier for p in players),
                      'active_count': sum(p['tier'] == tier for p in alerts) if level != 'unknown' else 0}
                     for tier in TIER_ORDER]
            next(t for t in tiers if t['id'] == 'current').update(
                count=len(top), active_count=sum(p['current_top'] for p in alerts))
            # Finished ranked games of watched players by local hour: when the strong ones play.
            hours = [0] * 24
            for (detected_at,) in self.db.execute('SELECT detected_at FROM events WHERE season=? AND verified=1',
                                                  (self.season,)):
                hours[time.localtime(detected_at).tm_hour] += 1
            events = []
            for row in self.db.execute('''SELECT id,steam_id,before_score,score,before_rank,rank,detected_at,since
                                          FROM events WHERE season=? AND verified=1
                                          ORDER BY id DESC LIMIT 60''', (self.season,)):
                events.append({'id': row[0], 'steam_id': row[1], 'before_score': row[2], 'score': row[3],
                               'delta': row[3] - row[2], 'before_rank': row[4], 'rank': row[5],
                               'detected_at': row[6], 'since': row[7]})
            notification = self._notification if (self.notify and running and self.enabled
                and self._notification and 0 <= now - self._notification['created_at'] <= FRESH_SECONDS
                and any(sid != owner_id and notification_eligible(
                    next((p for p in players if p['steam_id'] == sid), {}))
                    for sid in self._notification['steam_ids'])) else None
            return {'enabled': self.enabled, 'notify': self.notify, 'status': status, 'season': self.season,
                    'checked_at': self.checked_at, 'attempted_at': self.attempted_at,
                    'top_checked_at': self.top_checked_at if top else None,
                    'interval': POLL_SECONDS, 'recent_seconds': RECENT_SECONDS,
                    'historical_count': len(self.roster), 'seasons': [40, 41, 42, 43], 'level': level,
                    'danger': danger, 'tiers': tiers, 'roster_updated_at': self.roster_updated_at,
                    'players': players, 'top': top, 'events': events, 'hours': hours, 'notification': notification,
                    'sources': self.sources, 'message': self.message}

    def refresh(self):
        self.wake.set()

    def start(self):
        def monitor():
            due = 0
            while not self.stop.is_set():
                forced = self.wake.wait(1)
                self.wake.clear()
                if self.stop.is_set():
                    break
                if not self.enabled or not forts_running():
                    with self.lock:
                        self.status = 'paused' if self.enabled else 'disabled'
                        self._reset_activity()
                    due = 0
                    continue
                if forced or time.monotonic() >= due:
                    try:
                        self.ingest_sample(native_sample(current_season(), self.request_ids()))
                    except Exception:
                        logging.exception('Radar refresh failed')
                        self.ingest_sample({'status': 'unavailable', 'message': 'Не удалось проверить рейтинг Steam.'})
                    due = time.monotonic() + POLL_SECONDS

        def public_presence():
            due = 0
            while not self.stop.wait(1):
                if not self.enabled or not forts_running():
                    due = 0
                    continue
                if time.monotonic() < due:
                    continue
                from steam_service import community
                paused_for = community.blocked_for()
                if paused_for:
                    due = time.monotonic() + paused_for
                    continue
                sid, generation = self.next_presence_id(), self.season
                if sid and not self.stop.is_set() and self.enabled and forts_running():
                    from steam_data import profile
                    value = profile(sid, force=True, background=True)
                    if (value.get('presence_checked_at') and not value.get('throttled')
                            and forts_running() and self.enabled and generation == self.season):
                        self.ingest_profiles({sid: value})
                due = time.monotonic() + PRESENCE_SECONDS

        self.threads = [threading.Thread(target=monitor, name='ranked-radar', daemon=True),
                        threading.Thread(target=public_presence, name='ranked-presence', daemon=True)]
        for thread in self.threads:
            thread.start()

    def close(self):
        self.stop.set()
        self.wake.set()
        for thread in self.threads:
            thread.join(timeout=35)
        with self.lock:
            self.db.close()
