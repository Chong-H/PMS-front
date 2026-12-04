"""Upload prepared installers directly to AList; --check never mutates remote state."""
import argparse
import ast
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import quote, unquote, urlsplit
import xml.etree.ElementTree as ET

import requests

PARENT = '/NVMe硬盘/PassEPEE'
DEFAULT_URL = 'http://192.168.10.1:5244'


class UploadError(Exception):
    pass


def configuration(repo):
    values = {}
    try:
        for node in ast.parse((repo / 'download_backgrounds.py').read_text(encoding='utf-8-sig')).body:
            if isinstance(node, ast.Assign):
                for target in node.targets:
                    if isinstance(target, ast.Name) and target.id in ('ALIST_URL', 'USERNAME', 'PASSWORD'):
                        values[target.id] = ast.literal_eval(node.value)
    except (OSError, SyntaxError, ValueError, TypeError):
        pass
    base = os.environ.get('PASSEPEE_ALIST_URL', values.get('ALIST_URL', DEFAULT_URL))
    user = os.environ.get('PASSEPEE_ALIST_USER', values.get('USERNAME'))
    password = os.environ.get('PASSEPEE_ALIST_PASS', values.get('PASSWORD'))
    if not all(isinstance(value, str) and value for value in (base, user, password)):
        raise UploadError('AList credentials are unavailable; use local configuration or PASSEPEE_ALIST_*')
    base = base.rstrip('/')
    url = urlsplit(base)
    if url.scheme not in ('http', 'https') or not url.netloc or url.username or url.password or url.path or url.query or url.fragment:
        raise UploadError('AList URL must be an HTTP(S) service origin without embedded credentials')
    return base, (user, password)


def call(session, base, method, path, **kwargs):
    try:
        response = session.request(method, base + '/dav' + quote(path, safe='/'),
                                   timeout=(10, 600 if method == 'PUT' else 60), allow_redirects=False, **kwargs)
    except requests.RequestException:
        raise UploadError(method + ' failed: network or service unavailable') from None
    if not (200 <= response.status_code < 300 or method == 'MKCOL' and response.status_code == 405):
        response.close()
        raise UploadError(method + ' failed: HTTP ' + str(response.status_code))
    return response


def check(session, base, destination):
    with call(session, base, 'PROPFIND', PARENT, headers={'Depth': '1'}) as response:
        try:
            document = ET.fromstring(response.content)
        except ET.ParseError:
            raise UploadError('AList returned an invalid directory listing') from None
    namespace = {'d': 'DAV:'}
    exists = False
    for entry in document.findall('d:response', namespace):
        path = unquote(urlsplit(entry.findtext('d:href', '', namespace)).path).rstrip('/')
        if path.removeprefix('/dav') == destination:
            if entry.find('.//d:resourcetype/d:collection', namespace) is None:
                raise UploadError('The release destination conflicts with an existing file')
            exists = True
    print(json.dumps({'service': base, 'destination': destination, 'destination_exists': exists,
                      'directory_url': base + quote(destination, safe='/')}, ensure_ascii=False, indent=2))


def signature(path):
    stat = path.stat()
    return {'bytes': stat.st_size, 'mtime_ns': stat.st_mtime_ns}


def upload(session, base, destination, release, version, names, resume):
    files = []
    for name in names:
        path = release / name
        if not path.is_file() or path.stat().st_size == 0:
            raise UploadError('Release file is missing or empty: ' + name)
        files.append((path, signature(path)))
    receipt_path = release / 'upload-receipt.json'
    previous = {}
    if resume:
        try:
            previous = json.loads(receipt_path.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            pass
    if not isinstance(previous, dict) or previous.get('destination') != destination or previous.get('service') != base or previous.get('version') != version:
        previous = {}
    saved = {item['name']: item for item in previous.get('files', [])
             if isinstance(item, dict) and isinstance(item.get('name'), str)
             and isinstance(item.get('http_status'), int) and 200 <= item['http_status'] < 300}
    receipt = {'version': version, 'service': base, 'destination': destination, 'mode': 'direct-webdav',
               'directory_url': base + quote(destination, safe='/'), 'selected_files': names, 'status': 'in-progress'}

    def save():
        receipt['files'] = list(saved.values())
        receipt['updated_at_utc'] = datetime.now(timezone.utc).isoformat()
        temporary = receipt_path.with_suffix('.json.tmp')
        temporary.write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        temporary.replace(receipt_path)

    pending = [(path, info) for path, info in files if not resume or
               any(saved.get(path.name, {}).get(key) != value for key, value in info.items())]
    for path, _ in files:
        if path not in [item[0] for item in pending]:
            print('Skipped unchanged successful upload: ' + path.name, flush=True)
    if pending:
        with call(session, base, 'MKCOL', destination):
            pass
    save()
    for path, info in pending:
        saved.pop(path.name, None)
        save()
        print('Uploading: ' + path.name, flush=True)
        try:
            with path.open('rb') as stream, call(session, base, 'PUT', destination + '/' + path.name,
                                               data=stream, headers={'Content-Type': 'application/octet-stream'}) as response:
                status = response.status_code
            if signature(path) != info:
                raise UploadError('A local release file changed during upload: ' + path.name)
        except (UploadError, OSError) as error:
            receipt.update(status='failed', failed_file=path.name)
            save()
            raise UploadError(str(error) if isinstance(error, UploadError) else 'Could not read release file: ' + path.name) from None
        saved[path.name] = {'name': path.name, **info, 'http_status': status,
                            'url': base + quote(destination + '/' + path.name, safe='/')}
        save()
        print('Uploaded: ' + path.name + ' (HTTP ' + str(status) + ')', flush=True)
    receipt['status'] = 'completed'
    save()
    print('Publication completed: ' + receipt['directory_url'])
    for name in names:
        print(saved[name]['url'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo-root', required=True, type=Path)
    parser.add_argument('--release-dir', required=True, type=Path)
    parser.add_argument('--version', required=True)
    parser.add_argument('--platform', choices=('all', 'android', 'windows'), default='all')
    parser.add_argument('--check', action='store_true')
    parser.add_argument('--check-config', action='store_true', help='Validate local credentials only, without network or artifact access')
    parser.add_argument('--resume', action='store_true')
    args = parser.parse_args()
    if args.check_config:
        configuration(args.repo_root)
        print('AList local configuration is available.')
        return
    if not args.repo_root.is_absolute() or not args.release_dir.is_absolute():
        raise UploadError('--repo-root and --release-dir must be absolute paths')
    match = re.fullmatch(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?', args.version)
    if not match:
        raise UploadError('--version must be a semantic version')
    directory_version = f'{match[1]}.{match[2]}' if args.version == f'{match[1]}.{match[2]}.0' else args.version
    destination = PARENT + '/' + directory_version + '版本'
    names = ([f'PassEPEE_密码管理_{args.version}_安卓.apk'] if args.platform in ('all', 'android') else [])
    if args.platform in ('all', 'windows'):
        names += [f'PassEPEE_{args.version}_x64-setup.exe', f'PassEPEE_{args.version}_x64_en-US.msi']
    if (args.release_dir / '发布说明.md').is_file():
        names.append('发布说明.md')
    base, credentials = configuration(args.repo_root)
    with requests.Session() as session:
        session.trust_env = False
        session.auth = credentials
        if args.check:
            check(session, base, destination)
        else:
            upload(session, base, destination, args.release_dir, args.version, names, args.resume)


if __name__ == '__main__':
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
        sys.stderr.reconfigure(encoding='utf-8')
    try:
        main()
    except UploadError as error:
        print('Publication failed: ' + str(error), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print('Publication failed: unexpected local or service error', file=sys.stderr)
        sys.exit(1)
