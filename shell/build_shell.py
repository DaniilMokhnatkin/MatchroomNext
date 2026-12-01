"""Compile the native shell with the C# compiler that ships with Windows."""
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parent
PROJECT = ROOT.parent


def compiler():
    return Path(os.environ['WINDIR']) / 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'


def stamp(version, folder):
    """Manifest and assembly attributes carrying the release version (Properties → Details)."""
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    manifest = (ROOT / 'app.manifest').read_text(encoding='utf-8').replace(
        'version="0.4.0.0"', f'version="{version}"')
    (folder / 'app.manifest').write_text(manifest, encoding='utf-8')
    (folder / 'AssemblyInfo.cs').write_text(
        'using System.Reflection;\n'
        f'[assembly: AssemblyTitle("Matchroom Next")]\n'
        f'[assembly: AssemblyProduct("Matchroom Next")]\n'
        f'[assembly: AssemblyVersion("{version}")]\n'
        f'[assembly: AssemblyFileVersion("{version}")]\n'
        f'[assembly: AssemblyInformationalVersion("{version}")]\n', encoding='utf-8')
    return folder / 'app.manifest', folder / 'AssemblyInfo.cs'


def build(service_zip, output, version='0.4.0.0'):
    """Embed the zipped Python service folder and the WebView2 libraries into one EXE."""
    lib = ROOT / 'lib'
    framework = compiler().parent
    manifest, assembly_info = stamp(version, PROJECT / 'build_exe' / 'shell')
    command = [
        str(compiler()), '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/langversion:5',
        '/out:' + str(output),
        '/win32icon:' + str(PROJECT / 'assets/matchroom-next.ico'),
        '/win32manifest:' + str(manifest),
        '/r:System.dll', '/r:System.Core.dll', '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll',
        '/r:System.Web.Extensions.dll', '/r:System.IO.Compression.dll',
        '/r:' + str(lib / 'Microsoft.Web.WebView2.Core.dll'),
        '/r:' + str(lib / 'Microsoft.Web.WebView2.WinForms.dll'),
        '/resource:' + str(service_zip) + ',service.zip',
        '/resource:' + str(lib / 'Microsoft.Web.WebView2.Core.dll') + ',core.dll',
        '/resource:' + str(lib / 'Microsoft.Web.WebView2.WinForms.dll') + ',winforms.dll',
        '/resource:' + str(lib / 'WebView2Loader.dll') + ',loader.dll',
        '/lib:' + str(framework),
        str(ROOT / 'MatchroomShell.cs'), str(assembly_info),
    ]
    subprocess.run(command, check=True)
    return Path(output)
