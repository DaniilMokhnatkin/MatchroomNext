"""Build the portable Next EXE without packaging user data.

Two steps: PyInstaller builds the Python service (a console program so the
shell can read its output) as a folder, which is zipped; then the native shell
is compiled with that zip and the WebView2 libraries embedded. The result is
one file. The shell unpacks the service once per build into
MatchroomNextData\runtime, so Python is not unpacked into %TEMP% on every start.
"""
from pathlib import Path
import hashlib
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / 'shell'))
sys.path.insert(0, str(ROOT))
from version import FILE_VERSION, RELEASE_TAG as VERSION  # noqa: E402  (the one version source)
NAME = f'Matchroom Next {VERSION}'
SERVICE_NAME = 'MatchroomService'
# (source, destination inside the bundle). Client tests are not shipped.
RESOURCES = [
    ('web/index.html', 'web'), ('web/css', 'web/css'), ('web/js', 'web/js'),
    ('commander_names.json', '.'), ('ranked_watchlist.json', '.'), ('forts_icon.png', '.'),
    ('assets', 'assets'), ('lobby_native/NextLobbyBridge.exe', 'lobby_native'), ('fwr', 'fwr'),
]


def build_service():
    if not (ROOT / 'fwr/fwr.exe').is_file():
        raise SystemExit('Missing fwr/fwr.exe. Build the replay analyzer as described in README.md.')
    subprocess.run([sys.executable, str(ROOT / 'lobby_native/build_helper.py')], check=True)
    out = ROOT / 'build_exe' / 'service'
    command = [sys.executable, '-m', 'PyInstaller', '--noconfirm', '--clean',
               '--onedir', '--console', '--name', SERVICE_NAME,
               '--distpath', str(out), '--workpath', str(ROOT / 'build_exe' / 'work'),
               '--specpath', str(ROOT / 'build_exe'),
               '--exclude-module', 'pystray', '--exclude-module', 'PIL', '--exclude-module', 'tkinter',
               '--hidden-import', 'app_server', '--hidden-import', 'app_window',
               '--hidden-import', 'windows_notify', '--hidden-import', 'steam_service',
               '--hidden-import', 'live_match', '--hidden-import', 'fortstools', '--hidden-import', 'efficiency',
               '--hidden-import', 'casual_games', '--hidden-import', 'player_db', '--hidden-import', 'replay_analysis', '--hidden-import', 'demo', '--hidden-import', 'demo_live', '--hidden-import', 'replay_shots']
    icon = ROOT / 'assets' / 'matchroom-next.ico'
    if icon.exists():
        command.extend(['--icon', str(icon)])
    for source, destination in RESOURCES:
        command.extend(['--add-data', str(ROOT / source) + ':' + destination])
    command.append(str(ROOT / 'desktop_app.py'))
    subprocess.run(command, cwd=ROOT, check=True)
    folder = out / SERVICE_NAME
    if not (folder / (SERVICE_NAME + '.exe')).is_file():
        raise SystemExit('PyInstaller did not produce ' + str(folder / (SERVICE_NAME + '.exe')))
    return zip_service(folder, ROOT / 'build_exe' / 'service.zip')


def zip_service(folder, target):
    """Zip the service folder with stable order and times, so one build gives one digest."""
    folder, target = Path(folder), Path(target)
    files = sorted(p for p in folder.rglob('*') if p.is_file())
    with zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        for path in files:
            info = zipfile.ZipInfo(path.relative_to(folder).as_posix(), date_time=(2020, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, path.read_bytes())
    return target


def main():
    service = build_service()
    import build_shell
    executable = ROOT / 'dist' / (NAME + '.exe')
    executable.parent.mkdir(exist_ok=True)
    build_shell.build(service, executable, version=FILE_VERSION)
    digest = hashlib.sha256(executable.read_bytes()).hexdigest()
    (executable.parent / (NAME + '.sha256.txt')).write_text(
        digest + '  ' + executable.name + '\n', encoding='utf-8')
    print('Built:', executable)
    print('Size:', executable.stat().st_size, 'bytes')
    print('SHA-256:', digest)
    print('Unsigned portable build; Windows SmartScreen may warn.')


if __name__ == '__main__':
    main()
