"""Validation shared by the Steam leaderboard readers."""


def result_counters(row):
    details = row.get('details')
    if isinstance(details, dict):
        wins, losses = details.get('wins'), details.get('losses')
        if type(wins) is int and type(losses) is int and min(wins, losses) >= 0:
            return wins, losses
    return None, None


def counters_advance(before, after):
    return None not in (*before, *after) and all(new >= old for old, new in zip(before, after))
