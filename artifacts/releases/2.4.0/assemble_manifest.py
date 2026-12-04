import hashlib
import json
import sys
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

folder = Path(__file__).resolve().parent
root = folder.parents[2]
version = '2.4.0'
certificate = 'ba986121802b1519fb01624041cc35c0138feede23892432f84875cbabe36e68'
names = {
    f'PassEPEE_密码管理_{version}_安卓.apk': 'android-release-certificate',
    f'PassEPEE_{version}_x64-setup.exe': 'not-authenticode-signed',
    f'PassEPEE_{version}_x64_en-US.msi': 'not-authenticode-signed',
    f'PassEPEE_{version}_web.zip': 'not-applicable',
}
if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')

def digest(path):
    result = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            result.update(chunk)
    return result.hexdigest()

for config in [root / 'package.json', root / 'src-tauri/tauri.conf.json']:
    assert json.loads(config.read_text(encoding='utf-8'))['version'] == version

android = json.loads((folder / 'apk-verification.json').read_text(encoding='utf-8'))
assert android['versionName'] == version and android['versionCode'] == 2004000
assert android['package'] == 'com.pc.pmsdev' and android['minSdk'] == 24
assert android['signatureVerified'] and android['zipAlignment16KB']
assert android['certificateSha256'] == certificate
assert {entry['abi'] for entry in android['libraries']} == {'arm64-v8a', 'armeabi-v7a', 'x86', 'x86_64'}
assert all(entry['loadAlignment'] >= 16384 and entry['relro16KB'] for entry in android['libraries'])
windows = json.loads((folder / 'windows-verification.json').read_text(encoding='utf-8-sig'))
assert windows['productVersion'] == version and windows['msiProductVersion'] == version
assert windows['msiUpgradeCode'].lower().strip('{}') == '36d13464-c298-5e70-b585-6d86a7de2c5f'
assert windows['authenticodeSigned'] is False

web = folder / f'PassEPEE_{version}_web.zip'
with zipfile.ZipFile(web) as archive:
    assert archive.testzip() is None
    assert 'index.html' in archive.namelist()
    assert all(not name.startswith(('/', '\\')) and '..' not in Path(name).parts for name in archive.namelist())
    assert any(version.encode() in archive.read(name) for name in archive.namelist() if name.endswith('.js'))

artifacts = []
for name, signature in names.items():
    path = folder / name
    assert path.is_file() and path.stat().st_size > 0
    artifacts.append({'name': name, 'bytes': path.stat().st_size, 'sha256': digest(path), 'signature': signature})
assert artifacts[0]['sha256'] == android['sha256'] and artifacts[0]['bytes'] == android['bytes']

manifest = {
    'product': 'PassEPEE', 'version': version,
    'builtAt': datetime.now(timezone(timedelta(hours=8))).isoformat(),
    'tests': {'frontendPassed': 210, 'nativeSecurityPassed': 10, 'browserWebAuthnPassed': 47},
    'android': {'package': 'com.pc.pmsdev', 'versionCode': 2004000, 'certificateSha256': certificate,
                'minSdk': 24, 'abis': sorted(entry['abi'] for entry in android['libraries']),
                'elfLoadAndRelro16KB': True, 'zipAlignment16KB': True},
    'windows': {'architecture': 'x64', 'productVersion': version, 'authenticodeSigned': False},
    'web': {'staticBundle': web.name, 'requiresSecureContextForDeviceVerification': True,
            'verification': 'WebAuthn platform authenticator, userVerification required, device-bound credentials only'},
    'artifacts': artifacts,
}
(folder / 'release-manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
checksummed = [*names, '发布说明.md', 'release-manifest.json']
(folder / 'SHA256SUMS.txt').write_text(''.join(f'{digest(folder / name)}  {name}\n' for name in checksummed), encoding='utf-8')
print(json.dumps({'version': version, 'artifacts': artifacts, 'checksumFiles': len(checksummed)}, ensure_ascii=False))
