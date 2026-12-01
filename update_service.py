import hashlib
import json
import os
from pathlib import Path
import re
import threading
import time
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from urllib.parse import urlsplit

REPOSITORY = 'DaniilMokhnatkin/MatchroomNext'
API = 'https://api.github.com/repos/' + REPOSITORY + '/releases/latest'
MAX_SIZE = 100 * 1024 * 1024
# Only one download may run: a retry used to truncate the file a first attempt was still writing.
_install_lock = threading.Lock()


class UpdateBusy(ValueError):
    """An earlier install request is still downloading."""


def file_sha256(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as stream:
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def remove_stale_downloads(target, keep=None):
    for leftover in target.parent.glob(target.name + '*.update'):
        if leftover != keep:
            try:
                leftover.unlink()
            except OSError:
                pass


def version(value):
    match = re.fullmatch(r'v?(\d+)\.(\d+)(?:\.(\d+))?', value)
    if not match:
        raise ValueError('Invalid release version')
    return tuple(int(v or 0) for v in match.groups())


def check(current):
    request = Request(API, headers={'User-Agent': 'Matchroom-Next', 'Accept': 'application/vnd.github+json'})
    try:
        with urlopen(request, timeout=15) as response:
            release = json.load(response)
    except HTTPError as exc:
        if exc.code not in (403, 429):
            raise
        return check_without_api(current)
    tag = release['tag_name']
    newer = version(tag) > version(current.removeprefix('next-'))
    if not newer:
        return {'available': False, 'version': tag}
    expected = f'Matchroom.Next.{tag}.exe'
    assets = [a for a in release['assets'] if a.get('name') == expected]
    if len(assets) != 1:
        raise ValueError('Release executable is missing')
    asset = assets[0]
    digest = asset.get('digest', '')
    url = asset.get('browser_download_url', '')
    prefix = f'https://github.com/{REPOSITORY}/releases/download/{tag}/'
    if not url.startswith(prefix) or not re.fullmatch(r'sha256:[0-9a-f]{64}', digest):
        raise ValueError('Release checksum or URL is invalid')
    if not 1024 <= asset.get('size', 0) <= MAX_SIZE:
        raise ValueError('Release size is invalid')
    return {'available': True, 'version': tag, 'url': url, 'digest': digest[7:], 'size': asset['size']}


def check_without_api(current):
    base = 'https://github.com/' + REPOSITORY + '/releases/'
    with urlopen(Request(base + 'latest', headers={'User-Agent': 'Matchroom-Next'}), timeout=15) as response:
        final = urlsplit(response.geturl())
    prefix = '/' + REPOSITORY + '/releases/tag/'
    if final.scheme != 'https' or final.netloc.lower() != 'github.com' or not final.path.startswith(prefix):
        raise ValueError('Invalid latest release URL')
    tag = final.path[len(prefix):]
    if version(tag) <= version(current.removeprefix('next-')):
        return {'available': False, 'version': tag}
    filebase = 'Matchroom.Next.' + tag
    download = base + 'download/' + tag + '/'
    with urlopen(Request(download + filebase + '.sha256.txt', headers={'User-Agent': 'Matchroom-Next'}), timeout=15) as response:
        checksum = response.read(512).decode('ascii').strip()
    digest = checksum.split()[0] if checksum else ''
    if not re.fullmatch(r'[0-9a-f]{64}', digest):
        raise ValueError('Release checksum is invalid')
    return {'available': True, 'version': tag, 'url': download + filebase + '.exe', 'digest': digest, 'size': None}


def install(current, executable, parent_pid, handoff=None):
    """Download and verify the next release, then hand the file to the shell.

    The Matchroom Next window (the shell EXE) swaps itself for the verified file
    when the service has stopped, starts the new version and keeps the old EXE
    as *.previous until the new one reports that it runs.
    """
    if os.name != 'nt' or not executable or not parent_pid or handoff is None:
        raise ValueError('Updates require the portable Windows application')
    if not _install_lock.acquire(blocking=False):
        raise UpdateBusy('An update is already being downloaded')
    try:
        return _install(current, executable, handoff)
    finally:
        _install_lock.release()


def _install(current, executable, handoff):
    target = Path(executable).resolve()
    if target.suffix.lower() != '.exe' or not target.is_file():
        raise ValueError('Application executable not found')
    release = check(current)
    if not release['available']:
        raise ValueError('Already up to date')
    # A name of its own per attempt; older attempts' files are removed first.
    staged = target.with_name(f'{target.name}.{os.getpid()}-{time.monotonic_ns()}.update')
    remove_stale_downloads(target)
    digest = hashlib.sha256()
    try:
        req = Request(release['url'], headers={'User-Agent': 'Matchroom-Next'})
        with urlopen(req, timeout=30) as response, staged.open('wb') as output:
            total = 0
            while chunk := response.read(65536):
                total += len(chunk)
                if total > (release['size'] or MAX_SIZE):
                    raise ValueError('Unexpected download size')
                digest.update(chunk)
                output.write(chunk)
        if total < 1024 or (release['size'] is not None and total != release['size']) or digest.hexdigest() != release['digest']:
            raise ValueError('Update checksum mismatch')
        # Check what is actually on disk, the file that will replace the application.
        if staged.stat().st_size != total or file_sha256(staged) != release['digest']:
            raise ValueError('Update checksum mismatch')
        # The shell checks the digest again before it swaps the EXE.
        handoff(staged, release['digest'])
    except Exception:
        staged.unlink(missing_ok=True)
        raise
    return release['version']
