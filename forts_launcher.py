"""Open a replay in Forts.

Forts plays a .fwr that is given on its command line (`Forts.exe "...\\X.fwr"`),
the same way a double click on a replay file would. The game is started from its
own folder with the Steam app id in the environment, so Steam does not have to
relaunch it and the argument is kept.
"""
from __future__ import annotations

import os
from pathlib import Path
import subprocess
import time

from game_process import forts_running

FORTS_APP_ID = '410900'


class FortsRunning(RuntimeError):
    """Forts is open: only one copy can run, so the replay needs a restart of the game."""


def forts_executable() -> Path:
    from steam_native import locate_dll
    executable = locate_dll().with_name('Forts.exe')
    if not executable.is_file():
        raise RuntimeError('Не найден Forts.exe. Проверь, что игра установлена в Steam.')
    return executable


def close_forts(timeout=10.0):
    """Close Forts, also when it hangs, and give Steam a moment to notice."""
    subprocess.run(['taskkill', '/F', '/IM', 'Forts.exe'], capture_output=True,
                   creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0), timeout=15)
    deadline = time.monotonic() + timeout
    while forts_running(refresh=True):
        if time.monotonic() > deadline:
            raise RuntimeError('Не удалось закрыть Forts.')
        time.sleep(.3)
    time.sleep(1.5)


def watch_replay(path, *, restart=False, ranked_match=False, executable=None,
                 running=forts_running, close=close_forts, launch=subprocess.Popen):
    """Start Forts straight into the replay at `path` (a file Next already knows)."""
    path = Path(path)
    if path.suffix.lower() != '.fwr' or not path.is_file():
        raise ValueError('Файл реплея не найден: возможно, его удалили или переместили.')
    if running(refresh=True):
        if not restart:
            raise FortsRunning('Forts уже открыта. Перезапустить игру и открыть реплей?')
        if ranked_match:
            raise RuntimeError('Идёт рейтинговый матч: Next не будет закрывать Forts.')
        close()
    executable = Path(executable) if executable else forts_executable()
    environment = dict(os.environ, SteamAppId=FORTS_APP_ID, SteamGameId=FORTS_APP_ID)
    flags = getattr(subprocess, 'DETACHED_PROCESS', 0) | getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0)
    launch([str(executable), str(path.resolve())], cwd=str(executable.parent), env=environment,
           creationflags=flags, close_fds=True,
           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return {'ok': True, 'file': path.name}
