"""REV-13. Only for the disposable Linux environment in docs/FOX_CONNECTOR.md."""
import hashlib
import json
import os
from pathlib import Path
import socket
import sys
import tempfile
import time
import zipfile

DIGEST = {
    '0.2.3': '63cb19fabf90f16b099351869d0e8a97b5b250894f115bdeef37b1f40d507363',
    '0.2.2': '6a3e222c54de73646bd0e26b65c2d8a59a87efd0e3a8856b431d2f83ff48535d',
}
EXTENSION = 'bldpnblpnalnocbbkppfdcjaodcjejdg'
FILES = set('background.js fox-capture.js fox-page.js fox-picker-main.js icon.png '
            'manifest.json period.js popup.html popup.js secure-channel.js sync-core.js'.split())


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def guard(container, uid, interfaces, status, mounts, env):
    require(container and uid != 0, 'Docker Linux no privilegiado requerido')
    require(set(interfaces) == {'lo'}, 'red externa o interfaz inesperada')
    require(all(int(status[k], 16) == 0 for k in ('CapEff', 'CapPrm', 'CapBnd'))
            and status['NoNewPrivs'] == '1' and status['Seccomp'] == '2', 'privilegios')
    require(set(env) <= {'PATH', 'HOSTNAME', 'HOME', 'LANG', 'LC_ALL', 'TZ', 'TERM',
                         'PYTHONCOERCECLOCALE', 'PYTHONUTF8', 'PYTHONDONTWRITEBYTECODE'},
            'entorno no mínimo')
    require(env.get('HOME') == '/tmp' and env.get('PATH') == '/usr/local/bin:/usr/bin:/bin',
            'rutas no aisladas')
    required = {'/', '/tmp', '/input'}
    for path, kind, flags in mounts:
        required.discard(path)
        if path == '/':
            require('ro' in flags, 'raíz escribible')
        elif path == '/tmp':
            require(kind == 'tmpfs' and {'rw', 'nodev', 'nosuid'} <= flags, 'perfil no temporal')
        elif path == '/input':
            require('ro' in flags, 'entrada escribible')
        else:
            require(path in ('/etc/hosts', '/etc/hostname', '/etc/resolv.conf')
                    or (path.split('/')[1] in ('proc', 'dev', 'sys') and
                        kind in ('proc', 'sysfs', 'tmpfs', 'devpts', 'mqueue', 'cgroup2', 'devtmpfs')),
                    'montaje inesperado')
    require(not required, 'montajes ausentes')


def isolation():
    require(sys.platform == 'linux' and Path('/.dockerenv').is_file(), 'fuera de Docker Linux')
    status = dict(line.split(':', 1) for line in Path('/proc/self/status').read_text().splitlines()
                  if ':' in line)
    mounts = []
    for line in Path('/proc/self/mountinfo').read_text().splitlines():
        left, right = line.split(' - ', 1)
        parts = left.split()
        mounts.append((parts[4], right.split()[0], set(parts[5].split(','))))
    guard(True, os.getuid(), [name for _, name in socket.if_nameindex()],
          {k: v.strip() for k, v in status.items()}, mounts, os.environ)
    require(not any(Path('/tmp').iterdir()), 'tmp no vacío')
    require(Path('/proc/1/ns/net').readlink() == Path('/proc/self/ns/net').readlink(),
            'namespace inconsistente')


def load_packages(folder):
    result = {}
    for version, digest in DIGEST.items():
        path = folder / f'NAVE-Fox-{version}.zip'
        require(path.is_file() and not path.is_symlink() and path.stat().st_size < 2**22, 'ZIP')
        require(hashlib.sha256(path.read_bytes()).hexdigest() == digest, 'SHA-256 incorrecto')
        with zipfile.ZipFile(path) as z:
            require(set(z.namelist()) == FILES and len(z.namelist()) == len(FILES), 'contenido')
            result[version] = {name: z.read(name) for name in FILES}
        m = json.loads(result[version]['manifest.json'])
        require(m['version'] == version and m['manifest_version'] == 3, 'versión')
    return result


def safe_return(state, alarm):
    require(state.get('dailyActivationV2') is True and state.get('auto') is False
            and state.get('time') == '09:45' and state.get('periodMode') == 'current-month'
            and not alarm and not any(state.get(k) is not None for k in
                                      ('pendingImport', 'pendingScheduledDay', 'nextScheduledAt')),
            'retorno bloqueado')


def self_test():
    state = dict(dailyActivationV2=True, auto=False, time='09:45', periodMode='current-month')
    good = dict(container=True, uid=1001, interfaces=['lo'],
                status=dict(CapEff='0', CapPrm='0', CapBnd='0', NoNewPrivs='1', Seccomp='2'),
                env=dict(HOME='/tmp', PATH='/usr/local/bin:/usr/bin:/bin'),
                mounts=[('/', 'overlay', {'ro'}), ('/input', 'ext4', {'ro'}),
                        ('/tmp', 'tmpfs', {'rw', 'nodev', 'nosuid'})])
    guard(**good)
    safe_return(state, None)
    def denied(fn, *args, **kwargs):
        try:
            fn(*args, **kwargs)
        except RuntimeError:
            return
        raise AssertionError('guarda omitida')
    for bad in [dict(container=False), dict(uid=0), dict(interfaces=['lo','eth0']),
                dict(status={**good['status'], 'CapBnd':'1'}), dict(env={'TOKEN':'fake'}),
                dict(mounts=good['mounts'][:-1]),
                dict(mounts=good['mounts']+[('/home','ext4',{'ro'})]),
                dict(mounts=good['mounts'][:2]+[('/tmp','ext4',{'rw'})])]:
        denied(guard, **{**good, **bad})
    for key, value in [('dailyActivationV2', False), ('auto', True), ('pendingImport', {}),
                       ('pendingScheduledDay', 'test'), ('nextScheduledAt', 1)]:
        denied(safe_return, {**state, key:value}, None)
    denied(safe_return, state, True)
    print('PASS 8 isolation + 6 rollback denials, 2 positive controls; no browser')

def scenario(playwright, packages, pending):
    with tempfile.TemporaryDirectory(dir='/tmp') as tmp:
        profile = Path(tmp) / 'profile'
        extension = Path(tmp) / 'extension'
        extension.mkdir()
        expected = dict(auto=False, time='09:45', periodMode='current-month', dailyActivationV2=True)
        record = dict(version='0.2.2', start='2026-12-01', end='2026-12-31',
                      extractedAt='2026-12-02T12:00:00Z', confirmedAt='2026-12-02T12:01:00Z')
        history = dict(first=record, last=dict(record, confirmedAt='2026-12-03T12:01:00Z',
                                             extractedAt='2026-12-03T12:00:00Z'))
        expected.update(automaticHistory=history, lastScheduledSuccess='2026-12-03',
                        lastSuccess=dict(mode='scheduled', runId='synthetic', stored=7,
                                         at=history['last']['confirmedAt'],
                                         period=dict(start=record['start'], end=record['end'])))
        versions = ['0.2.2', '0.2.3'] if pending else ['0.2.2', '0.2.3', '0.2.2']
        for step, version in enumerate(versions):
            for name, data in packages[version].items():
                (extension / name).write_bytes(data)
            context = playwright.chromium.launch_persistent_context(
                str(profile), executable_path='/opt/chromium/chrome', headless=True,
                chromium_sandbox=True, offline=True, env=dict(HOME=tmp, PATH=os.environ['PATH'],
                LANG='C.UTF-8', TMPDIR=tmp), args=['--headless=new', '--disable-background-networking',
                '--disable-sync', f'--disable-extensions-except={extension}', f'--load-extension={extension}'])
            try:
                if not context.service_workers:
                    context.wait_for_event('serviceworker', timeout=15000)
                page = context.new_page()
                page.set_default_timeout(10000)
                page.goto(f'chrome-extension://{EXTENSION}/popup.html')
                require(page.evaluate('() => [chrome.runtime.id, chrome.runtime.getManifest().version]')
                        == [EXTENSION, version], 'identidad o versión')
                if step == 0:
                    page.wait_for_function('async () => (await chrome.storage.local.get("dailyActivationV2")).dailyActivationV2 === true')
                    if pending:
                        expected.update(pendingImport=dict(mode='scheduled', scheduledDay='2026-12-03',
                            periodStart=record['start'], periodEnd=record['end'], reportMode='official_month',
                            connectorVersion='0.2.2', extractedAt=history['last']['extractedAt']),
                            pendingScheduledDay='2026-12-04', nextScheduledAt=int(time.time()*1000)+60000)
                    page.evaluate('''async seed => {
                        await chrome.alarms.clear("navefox-daily");
                        await chrome.storage.local.remove("nextScheduledAt");
                        await chrome.storage.local.set(seed);
                    }''', expected)
                if step:
                    page.wait_for_function("() => document.getElementById('first-auto').textContent.includes('v0.2.2')")
                if step == 1 and pending:
                    page.locator('#clear-pending').click()
                    page.wait_for_function("() => document.getElementById('status').textContent.includes('Se conserva el pendiente')")
                    require(page.locator('#sync').is_disabled(), 'sync enabled')
                state = page.evaluate('() => chrome.storage.local.get(null)')
                alarm = page.evaluate('async () => !!(await chrome.alarms.get("navefox-daily"))')
                require(state == expected and not alarm, 'estado inesperado, detener')
                if pending and step == 0:
                    page.evaluate('when => chrome.alarms.create("navefox-daily", {when})', expected['nextScheduledAt'])
                    require(page.evaluate('async () => !!(await chrome.alarms.get("navefox-daily"))'), 'alarma ausente')
                if not pending:
                    safe_return(state, alarm)
                print('PASS', version, ('legacy-blocked' if step else 'legacy-seeded') if pending else 'clean', 'same ID, storage OK')
            finally:
                context.close()
            if pending and step == 0:
                time.sleep(max(0, expected['nextScheduledAt']/1000-time.time()+1))


def main():
    if sys.argv[1:] == ['--guards']:
        self_test()
        return
    require(sys.argv[1:] == ['--isolated'], 'modo no permitido')
    isolation()
    folder = Path('/input')
    require({x.name for x in folder.iterdir()} ==
            {'fox-mv3.py', *(f'NAVE-Fox-{v}.zip' for v in DIGEST)}, 'entrada no mínima')
    packages = load_packages(folder)
    from playwright.sync_api import sync_playwright
    with sync_playwright() as playwright:
        scenario(playwright, packages, True)
        scenario(playwright, packages, False)


if __name__ == '__main__':
    main()
