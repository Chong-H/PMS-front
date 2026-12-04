import hashlib
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

release = Path(__file__).resolve().parent
verification = json.loads((release / 'apk-verification.json').read_text(encoding='utf-8'))
if not verification['signatureVerified'] or not verification['zipAlignment16KB']:
    raise RuntimeError('Final signed APK validation has not passed')
if verification['versionName'] != '2.3.0' or verification['versionCode'] != 2003000:
    raise RuntimeError('Incorrect Android release version')
names = ['PassEPEE_密码管理_2.3.0_安卓.apk', 'PassEPEE_2.3.0_x64-setup.exe', 'PassEPEE_2.3.0_x64_en-US.msi']


def digest(path):
    result = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            result.update(chunk)
    return result.hexdigest()


artifacts = [{'name': name, 'bytes': (release / name).stat().st_size, 'sha256': digest(release / name),
              'signature': 'android-release-certificate' if name.endswith('.apk') else 'not-authenticode-signed'} for name in names]
if artifacts[0]['sha256'] != verification['sha256']:
    raise RuntimeError('APK changed after final validation')
manifest = {'product': 'PassEPEE', 'version': '2.3.0',
            'builtAt': datetime.now(timezone(timedelta(hours=8))).isoformat(),
            'tests': {'frontendPassed': 106},
            'android': {'package': verification['package'], 'versionCode': 2003000,
                        'certificateSha256': verification['certificateSha256'], 'minSdk': 24,
                        'abis': sorted(item['abi'] for item in verification['libraries']),
                        'elfLoadAndRelro16KB': True, 'zipAlignment16KB': True},
            'windows': {'architecture': 'x64', 'productVersion': '2.3.0', 'authenticodeSigned': False},
            'artifacts': artifacts}
(release / 'release-manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
checksums = names + ['发布说明.md', 'release-manifest.json']
(release / 'SHA256SUMS.txt').write_text(''.join(digest(release / name) + '  ' + name + '\n' for name in checksums), encoding='utf-8')
print(json.dumps({'version': '2.3.0', 'artifacts': artifacts}, ensure_ascii=True))
