"""Cached lobby facade; native reads run in isolated, session-guarded C# workers."""
from __future__ import annotations

import copy
import json
import math
import logging
import os
from pathlib import Path
import queue
import subprocess
import threading
import time

from game_process import forts_running
from steam_data import _native_lock

FORTS_APP_ID = '410900'
LAST_LOBBY_TTL = 6 * 3600


HIDDEN_NAMES = ('', 'player', 'игрок', '[unknown]')
# How often the lobby list is read while Forts runs. Waiting ranked rooms live
# for seconds, and every host seen teaches Next a player token.
LOBBY_POLL_SECONDS = 6
HELPER_MAX_PAUSE_SECONDS = 300


def ranked_queue(state):
    """Hosts of open ranked lobbies: who is searching for a ranked match right now."""
    if not state or not state.get('fresh') or state.get('game_running') is False:
        return None
    players = []
    for row in state.get('lobbies') or []:
        if row.get('ranked') is not True or row.get('in_progress') is not False or row.get('own'):
            continue
        owner = str(row.get('owner_id') or '')
        seated = row.get('players')
        if len(owner) != 17 or not owner.isdigit() or (seated is not None and seated != 1):
            continue
        name = (row.get('host') or '').strip()
        players.append({'steam_id': owner, 'name': None if name.casefold() in HIDDEN_NAMES else name,
                        'score': row.get('rank_score'), 'map': row.get('map') or None})
    players.sort(key=lambda player: -(player['score'] or 0))
    return {'count': len(players), 'players': players[:40], 'checked_at': state.get('checked_at')}


class LobbyService:
    def __init__(self, directory, transport=None):
        self.directory = Path(directory)
        self.settings_path = self.directory / 'lobby-settings.json'
        self.lock = threading.RLock()
        self.io_lock = threading.Lock()
        self.stop = threading.Event()
        self.wake = threading.Event()
        self.process = None
        self.responses = queue.Queue()
        # A crashed or hung helper is restarted with a growing pause.
        self.helper_failures = 0
        self.helper_retry_at = 0.0
        self.last_error = None
        self.last_error_logged = 0.0
        self.thread = None
        self.transport = transport
        self.pending_refresh = None
        self.busy = False
        self.notifier = None
        self.announced = None
        # Room ids already seen while Forts was open: a favourite host's room is announced once.
        self.seen_rooms = None
        self.state = {'status': 'checking', 'lobbies': [], 'game_running': False, 'fresh': False}
        self.settings = {'notify': False, 'favorites': [], 'favorite_hosts': [], 'last_lobby': None}
        try:
            saved = json.loads(self.settings_path.read_text(encoding='utf-8'))
            self.settings['notify'] = saved.get('notify') is True
            self.settings['favorites'] = [sid for sid in saved.get('favorites', []) if self.valid_id(sid)][:500]
            self.settings['favorite_hosts'] = [sid for sid in saved.get('favorite_hosts', []) if self.valid_host(sid)][:200]
            self.settings['last_lobby'] = self._clean_last(saved.get('last_lobby'))
        except (OSError, ValueError, TypeError):
            pass

    @staticmethod
    def valid_id(value):
        if not isinstance(value, str) or not value.isascii() or not value.isdecimal() or len(value) > 20:
            return False
        number = int(value)
        return (number >> 56 == 1 and (number >> 52) & 15 == 8 and
                (number >> 32) & 0x40000 != 0 and number & 0xffffffff != 0)

    @staticmethod
    def valid_host(value):
        """A SteamID64 of a person (public universe, individual account)."""
        if not isinstance(value, str) or not value.isascii() or not value.isdecimal() or len(value) != 17:
            return False
        number = int(value)
        return number >> 56 == 1 and (number >> 52) & 15 == 1 and number & 0xffffffff != 0

    @classmethod
    def _clean_last(cls, value):
        if not isinstance(value, dict) or not cls.valid_id(value.get('id')):
            return None
        at = value.get('at')
        if type(at) not in (int, float) or time.time() - at > LAST_LOBBY_TTL:
            return None

        def text(key):
            return str(value.get(key) or '')[:120]

        return {'id': value['id'], 'name': text('name'), 'map': text('map'), 'host': text('host'),
                'at': at, 'game_closed': value.get('game_closed') is True}

    def _save_settings(self, updated):
        self.directory.mkdir(parents=True, exist_ok=True)
        temporary = self.settings_path.with_suffix('.tmp')
        temporary.write_text(json.dumps(updated), encoding='utf-8')
        temporary.replace(self.settings_path)
        self.settings = updated

    def _start_helper(self):
        helper = Path(__file__).with_name('lobby_native') / 'NextLobbyBridge.exe'
        if not helper.exists():
            raise RuntimeError('Помощник лобби не собран. Запусти build_exe.py.')
        # Each helper gets its own queue, so the old reader's farewell cannot answer a new request.
        responses = self.responses = queue.Queue()
        self.process = subprocess.Popen(
            [str(helper), '--stdio'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, text=True, encoding='utf-8', bufsize=1,
            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        process = self.process
        def receive():
            try:
                for line in process.stdout:
                    try:
                        responses.put(json.loads(line.lstrip('﻿')))
                    except ValueError:
                        continue
            finally:
                responses.put({'error': 'Помощник лобби завершился.'})
        threading.Thread(target=receive, daemon=True, name='lobby-protocol').start()

    def _request(self, command, **body):
        with self.io_lock:
            if self.transport:
                return self.transport({'command': command, **body})
            if self.process is not None and self.process.poll() is not None:
                self._helper_failed()
            if self.process is None:
                wait = self.helper_retry_at - time.monotonic()
                if wait > 0:
                    raise RuntimeError(f'Помощник лобби перезапустится через {math.ceil(wait)} с.')
                self._start_helper()
            try:
                self.process.stdin.write(json.dumps({'command': command, **body}) + '\n')
                self.process.stdin.flush()
                result = self.responses.get(timeout=35)
            except (OSError, ValueError):
                self._helper_failed()
                raise RuntimeError('Помощник лобби остановился. Перезапускаем.')
            except queue.Empty:
                self._helper_failed()
                raise RuntimeError('Помощник лобби не отвечает. Перезапускаем.')
            if result.get('error'):
                if self.process.poll() is not None:
                    self._helper_failed()
                raise RuntimeError(result['error'])
            self.helper_failures = 0
            return result

    def _helper_failed(self):
        """Forget a dead or hung helper; the next request starts a new one after a pause."""
        process, self.process = self.process, None
        if process is not None:
            if process.poll() is None:
                process.kill()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                pass
            for stream in (process.stdin, process.stdout):
                try:
                    if stream:
                        stream.close()
                except OSError:
                    pass
        self.helper_failures += 1
        self.helper_retry_at = time.monotonic() + min(HELPER_MAX_PAUSE_SECONDS, 5 * 2 ** (self.helper_failures - 1))

    def snapshot(self):
        with self.lock:
            state = copy.deepcopy(self.state)
            state.update(busy=self.busy, notify=self.settings['notify'], favorites=list(self.settings['favorites']),
                         favorite_hosts=list(self.settings['favorite_hosts']),
                         last_lobby=self._clean_last(self.settings['last_lobby']))
            return state

    def _publish(self, state):
        with self.lock:
            self.state = state
            last = self.settings['last_lobby']
            # The game going away after a join is what makes the room worth offering again.
            if last and state.get('game_running') is False and not last.get('game_closed'):
                try:
                    self._save_settings(dict(self.settings, last_lobby=dict(last, game_closed=True)))
                except OSError:
                    logging.exception('Could not mark the last lobby')
        self._announce(state)
        self._announce_favorites(state)

    def _announce_favorites(self, state):
        """A favourite host opened a new room: one Windows notification for it."""
        if not state.get('fresh') or state.get('game_running') is False:
            return
        rows = [row for row in state.get('lobbies') or [] if isinstance(row, dict) and row.get('id')]
        with self.lock:
            hosts = set(self.settings['favorite_hosts'])
            first, seen = self.seen_rooms is None, self.seen_rooms or set()
            new = [row for row in rows if row['id'] not in seen and not row.get('own') and row.get('ranked') is not True
                   and str(row.get('owner_id') or '') in hosts]
            current = {row['id'] for row in rows}
            # Rooms close all the time: forget the old ones once the memory grows.
            self.seen_rooms = current if len(seen) > 5000 else seen | current
        if new and not first and self.notifier:
            self.notifier.favorite_room(new[0].get('host') or '', new[0].get('name') or '', len(new) - 1)

    def _announce(self, state):
        # The helper counts new rooms per process; a restart starts from zero again.
        sequence = state.get('notification_sequence')
        if type(sequence) is not int:
            return
        previous, self.announced = self.announced, sequence
        if (self.notifier and previous is not None and sequence > previous
                and state.get('fresh') and state.get('new_names')):
            self.notifier.new_rooms(state['new_names'])

    def refresh(self, once=False):
        if not isinstance(once, bool):
            raise ValueError('Некорректный режим запроса.')
        with self.lock:
            if self.busy or self.pending_refresh is not None:
                return self.snapshot()
            # A closed-game read can only be scheduled by this explicit endpoint.
            if self.state.get('game_running') is False and not once:
                return self.snapshot()
            self.pending_refresh = 'once' if once else 'read'
            self.busy = True
        self.wake.set()
        return self.snapshot()

    def configure(self, notify=None, favorite=None, forget_last=False, favorite_host=None):
        with self.lock:
            updated = copy.deepcopy(self.settings)
            if notify is not None:
                if not isinstance(notify, bool):
                    raise ValueError('Некорректная настройка уведомлений.')
                updated['notify'] = notify
            if favorite is not None:
                if not self.valid_id(favorite):
                    raise ValueError('Некорректный ID лобби.')
                if favorite in updated['favorites']:
                    updated['favorites'].remove(favorite)
                else:
                    updated['favorites'] = (updated['favorites'] + [favorite])[-500:]
            if favorite_host is not None:
                if not self.valid_host(favorite_host):
                    raise ValueError('Некорректный Steam ID хоста.')
                if favorite_host in updated['favorite_hosts']:
                    updated['favorite_hosts'].remove(favorite_host)
                else:
                    updated['favorite_hosts'] = (updated['favorite_hosts'] + [favorite_host])[-200:]
            if forget_last is True:
                updated['last_lobby'] = None
            self._save_settings(updated)
        self.wake.set()
        return self.snapshot()

    def join(self, lobby_id):
        if not self.valid_id(lobby_id):
            raise ValueError('Некорректный ID лобби.')
        # The controller rechecks its own snapshot, Steam and exact game session;
        # no client-supplied URL or host is ever passed to Process.Start.
        result = self._request('join', id=lobby_id)
        if not result.get('ok'):
            raise ValueError(result.get('message') or 'Вход недоступен.')
        self._remember_lobby(lobby_id)
        return result

    def _remember_lobby(self, lobby_id):
        with self.lock:
            row = next((r for r in self.state.get('lobbies', []) if r.get('id') == lobby_id), {})
            updated = copy.deepcopy(self.settings)
            updated['last_lobby'] = self._clean_last({
                'id': lobby_id, 'name': row.get('name'), 'map': row.get('map'), 'host': row.get('host'),
                'at': time.time()})
            try:
                self._save_settings(updated)
            except OSError:
                logging.exception('Could not remember the last lobby')

    def restart_game(self):
        """Close Forts if it is running (also when hung) and start it through Steam."""
        if os.name != 'nt':
            raise RuntimeError('Перезапуск доступен только в Windows.')
        if forts_running(refresh=True):
            from forts_launcher import close_forts
            close_forts()
        try:
            os.startfile('steam://rungameid/' + FORTS_APP_ID)
        except OSError:
            raise RuntimeError('Не удалось запустить Forts через Steam.')
        self.wake.set()
        return {'ok': True}

    def sound(self):
        return self._request('sound')

    def start(self):
        def monitor():
            due = 0
            last_session = None
            sent_notify = None
            while not self.stop.is_set():
                try:
                    # Detection serves both the chime and Windows toasts; only the chime is optional here.
                    sound = self.settings['notify']
                    wanted = (sound or bool(self.notifier and self.notifier.enabled()), sound)
                    if sent_notify != wanted:
                        self._request('notify', enabled=wanted[0], sound=sound)
                        sent_notify = wanted
                    state = self._request('status')
                    session = state.get('session')
                    if session != last_session:
                        due = 0
                        last_session = session
                    self._publish(state)
                    with self.lock:
                        command = self.pending_refresh
                        self.pending_refresh = None
                    if command or (state.get('game_running') and time.monotonic() >= due):
                        with self.lock:
                            self.busy = True
                        # Ranks/activity use the same lock, so independent Steam
                        # workers cannot initialize concurrently.
                        with _native_lock:
                            if self.stop.is_set():
                                break
                            self._publish(self._request(command or 'read'))
                        due = time.monotonic() + LOBBY_POLL_SECONDS
                except Exception as exc:
                    # The same failure repeats every second while it lasts: log it once per change or 5 minutes.
                    if str(exc) != self.last_error or time.monotonic() - self.last_error_logged > 300:
                        logging.exception('Lobby monitoring failed')
                        self.last_error, self.last_error_logged = str(exc), time.monotonic()
                    with self.lock:
                        self.state.update(status='error', message=str(exc), fresh=False)
                        for row in self.state.get('lobbies', []):
                            row['can_join'] = False
                finally:
                    with self.lock:
                        self.busy = False
                self.wake.wait(1)
                self.wake.clear()
        self.thread = threading.Thread(target=monitor, daemon=True, name='lobby-monitor')
        self.thread.start()

    def close(self):
        self.stop.set()
        self.wake.set()
        if self.thread:
            self.thread.join(timeout=40)
        with self.io_lock:
            if self.process and self.process.poll() is None:
                try:
                    self.process.stdin.write('{"command":"quit"}\n')
                    self.process.stdin.flush()
                    self.process.wait(timeout=5)
                except (OSError, subprocess.TimeoutExpired):
                    self.process.kill()
                    self.process.wait(timeout=5)
            if self.process:
                for stream in (self.process.stdin, self.process.stdout):
                    if stream:
                        stream.close()
