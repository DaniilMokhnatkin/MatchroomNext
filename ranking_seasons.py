"""Calendar and Steam confirmation for the ranked season."""
from datetime import date, datetime, timezone
import logging
from time import monotonic

ANCHOR_SEASON = 44
ANCHOR_START = date(2026, 10, 1)
SEASON_PROBE_INTERVAL = 60
# Forts names its 1v1 boards s01_Multiplayer1 ... s44_Multiplayer1. From season 45
# on, Forts.exe keeps the board names in encrypted strings and reveals each one only
# when its season starts, so a season becomes readable here once its name is added.
LAST_NUMBERED_SEASON = 44
HIDDEN_BOARD_NAMES = {
    45: 'Nje6cS2wNWtemRKTAGnAyvyxS9SxG2Vb',
}
_steam_season = None
_next_probe = 0


def board_unknown_message(season):
    return (f'Matchroom пока не знает таблицу Steam сезона {int(season)}: Forts скрывает её имя до начала сезона. '
            'Очки за матчи этого сезона появятся после обновления Matchroom.')


def leaderboard_name(season):
    """Steam leaderboard name of a season's 1v1 board, or None while it is unknown."""
    season = int(season)
    if 1 <= season <= LAST_NUMBERED_SEASON:
        return f's{season:02d}_Multiplayer1'
    return HIDDEN_BOARD_NAMES.get(season)


def _calendar_season(today=None):
    today = today if today is not None else datetime.now(timezone.utc).date()
    months = (today.year - ANCHOR_START.year) * 12 + today.month - ANCHOR_START.month
    return max(1, ANCHOR_SEASON + months // 2)


def current_season(today=None):
    expected = _calendar_season(today)
    confirmed = _steam_season
    if today is None and confirmed and confirmed[0] == expected:
        return confirmed[1]
    return expected


def refresh_steam_season():
    """Keep reading the previous board until Steam publishes the scheduled board."""
    global _steam_season, _next_probe
    expected = _calendar_season()
    now = monotonic()
    if _steam_season == (expected, expected) or now < _next_probe:
        return
    if leaderboard_name(expected) is None:
        # The board cannot be found without its name: follow the calendar and stop probing.
        if _steam_season != (expected, expected):
            logging.warning('The Steam board name of ranked season %s is not known yet.', expected)
        _steam_season = (expected, expected)
        return
    _next_probe = now + SEASON_PROBE_INTERVAL
    from steam_data import _native_lock
    from steam_service import native
    with _native_lock:
        result = native.call('season', [expected], timeout=12)
    confirmed = result.get('season')
    if result.get('status') == 'ok' and confirmed in (expected, expected - 1):
        state = (expected, confirmed)
        if _steam_season != state:
            logging.info('Steam confirmed ranked season %s (calendar: %s).', confirmed, expected)
        _steam_season = state


def season_end_date(season):
    month = ANCHOR_START.year * 12 + ANCHOR_START.month - 1 + 2 * (int(season) - ANCHOR_SEASON + 1)
    year, month_index = divmod(month, 12)
    return date(year, month_index + 1, 1)
