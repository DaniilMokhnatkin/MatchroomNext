"""The one place the Matchroom Next version is written.

Everything else derives from it: the service's version string (compared with
the latest GitHub release by the updater), the release tag and EXE name in
build_exe.py, and the file version stamped into the shell EXE.
"""

VERSION = '0.16.0'

APP_VERSION = 'next-' + VERSION          # what the running service reports
RELEASE_TAG = 'v' + VERSION              # GitHub release tag and EXE name
FILE_VERSION = VERSION + '.0'            # Windows file version: four numbers
