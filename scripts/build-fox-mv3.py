"""Rebuild the two pinned Fox ZIPs and the DEV kit without browser or network."""
import hashlib
import io
from pathlib import Path
import runpy
import subprocess
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path('extension/fox-connector')
HARNESS = ROOT / 'scripts/fox-mv3.py'
SPEC = runpy.run_path(str(HARNESS))
# Reproduce historical Windows archive metadata, including mixed line endings.
STAMP = {'0.2.2': (2026, 12, 17, 22, 13, 28), '0.2.3': (2026, 12, 18, 2, 44, 14)}
LF_ONLY = {61, 62, *range(71, 84), 88, 91, 93}


def lf(path):
    return path.read_bytes().replace(b'\r\n', b'\n')


def archive(files, stamp):
    buf = io.BytesIO()
    with ZipFile(buf, 'w') as out:
        for name, data in sorted(files.items()):
            info = ZipInfo(name, stamp)
            info.create_system = 0
            info.external_attr = 0o600 << 16
            out.writestr(info, data, compress_type=ZIP_DEFLATED)
    return buf.getvalue()


def build():
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        src = work / SOURCE
        src.mkdir(parents=True)
        for name in SPEC['FILES']:
            path = ROOT / SOURCE / name
            (src / name).write_bytes(path.read_bytes() if name.endswith('.png') else lf(path))
        kit = {'FOX_CONNECTOR.md': lf(ROOT / 'docs/FOX_CONNECTOR.md'),
               'input/fox-mv3.py': lf(HARNESS)}
        for version in ('0.2.3', '0.2.2'):
            if version == '0.2.2':
                subprocess.run(['git','apply','--no-index','--whitespace=error','-'],
                               input=lf(ROOT / 'scripts/fox-mv3-base.patch'), cwd=work, check=True)
            files = {}
            for name in SPEC['FILES']:
                data = (src / name).read_bytes() if name.endswith('.png') else lf(src / name)
                if version == '0.2.3' and not name.endswith('.png'):
                    data = b''.join(line if name == 'sync-core.js' and n in LF_ONLY else
                                    line.replace(b'\n', b'\r\n')
                                    for n, line in enumerate(data.splitlines(True), 1))
                files[name] = data
            data = archive(files, STAMP[version])
            digest = hashlib.sha256(data).hexdigest()
            print(version, digest)
            if digest != SPEC['DIGEST'][version]:
                raise RuntimeError('ZIP hash mismatch: verify source and zlib version')
            name = f'NAVE-Fox-{version}.zip'
            (work / name).write_bytes(data)
            kit['input/' + name] = data
        SPEC['load_packages'](work)
        return archive(kit, STAMP['0.2.3'])


if __name__ == '__main__':
    payload = build()
    target = ROOT / 'tmp/Fox-MV3-DEV-review-0.2.3.zip'
    target.parent.mkdir(exist_ok=True)
    with target.open('xb') as out:
        out.write(payload)
    print(target.name, hashlib.sha256(payload).hexdigest())