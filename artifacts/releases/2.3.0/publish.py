"""Publish only the allowlisted release files; credentials are read in memory."""
import ast
import hashlib
import json
import sys
import uuid
from pathlib import Path
from urllib.parse import quote

import requests

sys.stdout.reconfigure(encoding='utf-8')
RELEASE = Path(__file__).resolve().parent
PROJECT = RELEASE.parents[2]
PARENT = '/NVMe硬盘/PassEPEE'
DESTINATION = PARENT + '/2.3版本'
NAMES = [
    'PassEPEE_密码管理_2.3.0_安卓.apk',
    'PassEPEE_2.3.0_x64-setup.exe',
    'PassEPEE_2.3.0_x64_en-US.msi',
    '发布说明.md', 'release-manifest.json', 'SHA256SUMS.txt',
]


def sha256(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def config():
    values = {}
    tree = ast.parse((PROJECT / 'download_backgrounds.py').read_text(encoding='utf-8'))
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id in ('ALIST_URL', 'USERNAME', 'PASSWORD'):
                    values[target.id] = ast.literal_eval(node.value)
    if len(values) != 3:
        raise RuntimeError('The existing AList configuration could not be read')
    return values


def main():
    if sys.argv[1:] != ['--publish']:
        raise RuntimeError('Pass --publish to upload this prepared release')
    for name in NAMES:
        if not (RELEASE / name).is_file():
            raise RuntimeError('Missing release artifact: ' + name)
    frozen = {name: {'bytes': (RELEASE / name).stat().st_size, 'sha256': sha256(RELEASE / name)} for name in NAMES}
    manifest = json.loads((RELEASE / 'release-manifest.json').read_text(encoding='utf-8'))
    if manifest['version'] != '2.3.0' or manifest['android']['versionCode'] != 2003000:
        raise RuntimeError('Release metadata has the wrong version')
    if manifest['android']['certificateSha256'] != 'ba986121802b1519fb01624041cc35c0138feede23892432f84875cbabe36e68':
        raise RuntimeError('Android release certificate does not match the previous release')
    for item in manifest['artifacts']:
        if item['name'] not in NAMES or frozen[item['name']]['sha256'] != item['sha256']:
            raise RuntimeError('An artifact changed after validation: ' + item['name'])

    credentials = config()
    base = credentials['ALIST_URL'].rstrip('/')
    session = requests.Session()
    session.trust_env = False

    def result(response):
        response.raise_for_status()
        data = response.json()
        if data.get('code') != 200:
            raise RuntimeError('AList operation failed: ' + str(data.get('code')))
        return data.get('data')

    def post(endpoint, body):
        return result(session.post(base + endpoint, json=body, timeout=(10, 120)))

    login = post('/api/auth/login', {'username': credentials['USERNAME'], 'password': credentials['PASSWORD']})
    session.headers['Authorization'] = login['token']

    def listing(path):
        return post('/api/fs/list', {'path': path, 'password': '', 'page': 1, 'per_page': 0, 'refresh': True})['content'] or []

    if any(item['name'] == '2.3版本' for item in listing(PARENT)):
        raise RuntimeError('Release directory already exists; no files were overwritten')
    staging = PARENT + '/.upload-2.3.0-' + uuid.uuid4().hex
    post('/api/fs/mkdir', {'path': staging})
    print('Created release staging directory', flush=True)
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
                }, timeout=(10, 300)))
            digest = hashlib.sha256()
            count = 0
            with download.get(base + '/dav' + quote(remote, safe='/'), stream=True, timeout=(10, 180)) as response:
                response.raise_for_status()
                for chunk in response.iter_content(1024 * 1024):
                    digest.update(chunk)
                    count += len(chunk)
            if count != frozen[name]['bytes'] or digest.hexdigest() != frozen[name]['sha256']:
                raise RuntimeError('Uploaded bytes failed SHA-256 validation: ' + name)
            print('Uploaded and verified: ' + name, flush=True)
    if any(item['name'] == '2.3版本' for item in listing(PARENT)):
        raise RuntimeError('Release destination appeared during upload; staging was preserved')
    post('/api/fs/rename', {'path': staging, 'name': '2.3版本'})
    published = {item['name']: item['size'] for item in listing(DESTINATION)}
    for name in NAMES:
        if published.get(name) != frozen[name]['bytes']:
            raise RuntimeError('Published directory validation failed: ' + name)
    receipt = {'version': '2.3.0', 'directory': DESTINATION,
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
