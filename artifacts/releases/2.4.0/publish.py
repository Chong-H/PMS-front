"""Validate and publish only the seven allowlisted 2.4.0 release files."""
import ast
import hashlib
import json
import re
import sys
import uuid
from pathlib import Path
from urllib.parse import quote, urlsplit

import requests

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')
RELEASE = Path(__file__).resolve().parent
PROJECT = RELEASE.parents[2]
VERSION = '2.4.0'
VERSION_CODE = 2004000
CERTIFICATE_SHA256 = 'ba986121802b1519fb01624041cc35c0138feede23892432f84875cbabe36e68'
PARENT = '/NVMe硬盘/PassEPEE'
DIRECTORY_NAME = '2.4版本'
DESTINATION = PARENT + '/' + DIRECTORY_NAME
ARTIFACT_SIGNATURES = {
    'PassEPEE_密码管理_2.4.0_安卓.apk': 'android-release-certificate',
    'PassEPEE_2.4.0_x64-setup.exe': 'not-authenticode-signed',
    'PassEPEE_2.4.0_x64_en-US.msi': 'not-authenticode-signed',
    'PassEPEE_2.4.0_web.zip': 'not-applicable',
}
NAMES = [*ARTIFACT_SIGNATURES, '发布说明.md', 'release-manifest.json', 'SHA256SUMS.txt']


def sha256(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def validate_release():
    for name in NAMES:
        path = RELEASE / name
        if not path.is_file() or path.is_symlink() or path.stat().st_size <= 0:
            raise RuntimeError('Missing, empty or non-regular release artifact: ' + name)
    frozen = {name: {'bytes': (RELEASE / name).stat().st_size, 'sha256': sha256(RELEASE / name)} for name in NAMES}
    manifest = json.loads((RELEASE / 'release-manifest.json').read_text(encoding='utf-8-sig'))
    if manifest.get('product') != 'PassEPEE' or manifest.get('version') != VERSION:
        raise RuntimeError('Release metadata has the wrong product or version')
    android = manifest.get('android', {})
    if android.get('versionCode') != VERSION_CODE or android.get('package') != 'com.pc.pmsdev':
        raise RuntimeError('Android release metadata has the wrong package or version')
    if android.get('certificateSha256') != CERTIFICATE_SHA256:
        raise RuntimeError('Android release certificate does not match the previous release')
    windows = manifest.get('windows', {})
    if windows.get('productVersion') != VERSION or windows.get('architecture') != 'x64' or windows.get('authenticodeSigned') is not False:
        raise RuntimeError('Windows release metadata must identify version 2.4.0, x64 and unsigned installers')
    artifacts = manifest.get('artifacts')
    if not isinstance(artifacts, list) or len(artifacts) != len(ARTIFACT_SIGNATURES):
        raise RuntimeError('Manifest must contain exactly the four allowlisted binary artifacts')
    seen = set()
    for item in artifacts:
        name = item.get('name') if isinstance(item, dict) else None
        if name not in ARTIFACT_SIGNATURES or name in seen:
            raise RuntimeError('Manifest contains an unexpected or duplicate artifact')
        seen.add(name)
        if item.get('signature') != ARTIFACT_SIGNATURES[name]:
            raise RuntimeError('Incorrect artifact signature description: ' + name)
        if item.get('bytes') != frozen[name]['bytes'] or item.get('sha256') != frozen[name]['sha256']:
            raise RuntimeError('An artifact changed after validation: ' + name)
    checksums = {}
    for line in (RELEASE / 'SHA256SUMS.txt').read_text(encoding='utf-8-sig').splitlines():
        match = re.fullmatch(r'([0-9a-f]{64})  (.+)', line)
        if not match or match[2] in checksums:
            raise RuntimeError('Malformed or duplicate SHA256SUMS entry')
        checksums[match[2]] = match[1]
    if set(checksums) != set(NAMES) - {'SHA256SUMS.txt'}:
        raise RuntimeError('SHA256SUMS must cover exactly the six non-checksum release files')
    for name, digest in checksums.items():
        if frozen[name]['sha256'] != digest:
            raise RuntimeError('SHA256SUMS no longer matches: ' + name)
    return frozen


def config():
    # Read literal configuration only. Never execute this file or print credentials.
    values = {}
    tree = ast.parse((PROJECT / 'download_backgrounds.py').read_text(encoding='utf-8-sig'))
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id in ('ALIST_URL', 'USERNAME', 'PASSWORD'):
                    values[target.id] = ast.literal_eval(node.value)
    if set(values) != {'ALIST_URL', 'USERNAME', 'PASSWORD'} or not all(isinstance(value, str) and value for value in values.values()):
        raise RuntimeError('The existing AList configuration could not be read')
    parsed = urlsplit(values['ALIST_URL'].rstrip('/'))
    if parsed.scheme != 'http' or parsed.netloc != '192.168.10.1:5244' or parsed.path or parsed.query or parsed.fragment:
        raise RuntimeError('AList configuration is not the verified publication service')
    return values


def verify_listing(items, frozen):
    if len(items) != len(NAMES) or {item.get('name') for item in items} != set(NAMES):
        raise RuntimeError('Published directory must contain exactly the seven allowlisted files')
    for item in items:
        if item.get('is_dir') is not False or item.get('size') != frozen[item['name']]['bytes']:
            raise RuntimeError('Published directory size or file-type validation failed: ' + item['name'])


def main():
    if sys.argv[1:] not in (['--check'], ['--publish']):
        raise RuntimeError('Pass --check for local validation or --publish to upload the prepared release')
    frozen = validate_release()
    if sys.argv[1:] == ['--check']:
        print(json.dumps({'version': VERSION, 'validatedFiles': len(NAMES), 'networkUsed': False}), flush=True)
        return

    credentials = config()
    base = credentials['ALIST_URL'].rstrip('/')
    with requests.Session() as session:
        session.trust_env = False

        def result(response):
            response.raise_for_status()
            if response.status_code != 200:
                raise RuntimeError('Unexpected AList HTTP status: ' + str(response.status_code))
            data = response.json()
            if data.get('code') != 200:
                raise RuntimeError('AList operation failed: ' + str(data.get('code')))
            return data.get('data')

        def post(endpoint, body):
            return result(session.post(base + endpoint, json=body, timeout=(10, 120), allow_redirects=False))

        login = post('/api/auth/login', {'username': credentials['USERNAME'], 'password': credentials['PASSWORD']})
        if not isinstance(login, dict) or not isinstance(login.get('token'), str) or not login['token']:
            raise RuntimeError('AList login did not return a usable session')
        session.headers['Authorization'] = login['token']

        def listing(path):
            entries = []
            page = 1
            while True:
                data = post('/api/fs/list', {'path': path, 'password': '', 'page': page, 'per_page': 100, 'refresh': True})
                content = data.get('content') or []
                entries.extend(content)
                total = data.get('total')
                if len(content) < 100 or (isinstance(total, int) and len(entries) >= total):
                    return entries
                page += 1

        if any(item['name'] == DIRECTORY_NAME for item in listing(PARENT)):
            raise RuntimeError('Release directory already exists; no files were overwritten')
        staging = PARENT + '/.upload-' + VERSION + '-' + uuid.uuid4().hex
        post('/api/fs/mkdir', {'path': staging})
        print('Created release staging directory: ' + staging, flush=True)
        with requests.Session() as download:
            download.trust_env = False
            download.auth = (credentials['USERNAME'], credentials['PASSWORD'])
            for name in NAMES:
                local = RELEASE / name
                remote = staging + '/' + name
                if local.stat().st_size != frozen[name]['bytes'] or sha256(local) != frozen[name]['sha256']:
                    raise RuntimeError('A prepared release file changed before upload: ' + name)
                with local.open('rb') as stream:
                    result(session.put(base + '/api/fs/put', data=stream, headers={
                        'File-Path': quote(remote, safe=''), 'As-Task': 'false',
                        'Content-Type': 'application/octet-stream', 'Content-Length': str(frozen[name]['bytes']),
                    }, timeout=(10, 300), allow_redirects=False))
                digest = hashlib.sha256()
                count = 0
                with download.get(base + '/dav' + quote(remote, safe='/'), stream=True, timeout=(10, 180), allow_redirects=False) as response:
                    response.raise_for_status()
                    if response.status_code != 200 or 'text/html' in response.headers.get('Content-Type', '').lower():
                        raise RuntimeError('WebDAV did not return the original release file: ' + name)
                    for chunk in response.iter_content(1024 * 1024):
                        digest.update(chunk)
                        count += len(chunk)
                if count != frozen[name]['bytes'] or digest.hexdigest() != frozen[name]['sha256']:
                    raise RuntimeError('Uploaded bytes failed SHA-256 validation: ' + name)
                print('Uploaded and verified: ' + name, flush=True)
        verify_listing(listing(staging), frozen)
        if any(item['name'] == DIRECTORY_NAME for item in listing(PARENT)):
            raise RuntimeError('Release destination appeared during upload; staging was preserved')
        post('/api/fs/rename', {'path': staging, 'name': DIRECTORY_NAME})
        verify_listing(listing(DESTINATION), frozen)

    receipt = {'version': VERSION, 'directory': DESTINATION,
               'url': base + quote(DESTINATION, safe='/'),
               'verifiedFiles': [{'name': name, **frozen[name]} for name in NAMES]}
    (RELEASE / 'upload-receipt.json').write_text(json.dumps(receipt, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'published': DESTINATION, 'verifiedFiles': len(NAMES)}, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        if isinstance(error, requests.RequestException):
            status = error.response.status_code if error.response is not None else 'unavailable'
            detail = 'HTTP status ' + str(status)
        elif isinstance(error, RuntimeError):
            detail = str(error)
        else:
            detail = type(error).__name__
        print('Release upload failed: ' + detail, file=sys.stderr, flush=True)
        sys.exit(1)
