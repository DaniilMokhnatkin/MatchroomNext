"""Validation shared by the Steam leaderboard readers.

Forts books every ranked game as a loss the moment it starts (losses + 1, the stake
taken off the score) and, if the game is won, turns that loss into a win with 32 points
back (wins + 1, losses - 1). A newer leaderboard row may therefore have one loss fewer
than an older one, but only together with a new win.
"""


def result_counters(row):
    details = row.get('details')
    if isinstance(details, dict):
        wins, losses = details.get('wins'), details.get('losses')
        if type(wins) is int and type(losses) is int and min(wins, losses) >= 0:
            return wins, losses
    return None, None


def counters_advance(before, after):
    """True when the counters `after` are the same state as `before` or a later one."""
    if None in (*before, *after):
        return False
    (wins, losses), (new_wins, new_losses) = before, after
    # One open stake at most can turn from a loss into a win.
    return new_wins >= wins and new_losses >= losses - min(1, new_wins - wins)


def progress(counters):
    """Orders the states of one entry: a stake and a win each move it forward by one."""
    wins, losses = counters
    return None if None in (wins, losses) else 2 * wins + losses
