"""Calendar and Steam confirmation for the ranked season."""
from datetime import date, datetime, timezone
import logging
from time import monotonic

ANCHOR_SEASON = 44
ANCHOR_START = date(2026, 10, 1)
SEASON_PROBE_INTERVAL = 60
_steam_season = None
_next_probe = 0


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
