"""Directly upload the 2.4.1 installers using the BUILD.md WebDAV workflow.

--check only lists the remote parent/destination; it never creates or uploads files.
--publish requires all installers locally before any remote mutation.
Use --file NAME (repeatable) to retry only selected allowlisted files.
"""
import argparse
import ast
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
from urllib.parse import quote, unquote, urlsplit
import xml.etree.ElementTree as ET

import requests


if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')
if hasattr(sys.stderr, 'reconfigure'):
    sys.stderr.reconfigure(encoding='utf-8')

RELEASE = Path(__file__).resolve().parent
PROJECT = RELEASE.parents[2]
VERSION = '2.4.1'
BASE = 'http://192.168.10.1:5244'
PARENT = '/NVMe硬盘/PassEPEE'
DESTINATION = PARENT + '/2.4.1版本'
INSTALLERS = (
    'PassEPEE_密码管理_2.4.1_安卓.apk',
    'PassEPEE_2.4.1_x64-setup.exe',
    'PassEPEE_2.4.1_x64_en-US.msi',
)
NOTES = '发布说明.md'
ALLOWLIST = (*INSTALLERS, NOTES)
DAV = {'d': 'DAV:'}


class PublishError(Exception):
    """Only sanitized, noncredential messages may be raised by this script."""


def load_credentials():
    # Parse static fields only. Never import/execute this private configuration.
    try:
        tree = ast.parse((PROJECT / 'download_backgrounds.py').read_text(encoding='utf-8-sig'))
        values = {}
        for node in tree.body:
            if isinstance(node, ast.Assign):
                for target in node.targets:
                    if isinstance(target, ast.Name) and target.id in ('ALIST_URL', 'USERNAME', 'PASSWORD'):
                        values[target.id] = ast.literal_eval(node.value)
    except (OSError, SyntaxError, ValueError, TypeError):
        raise PublishError('Could not read literal fields from the existing local AList configuration') from None
    if set(values) != {'ALIST_URL', 'USERNAME', 'PASSWORD'} or not all(isinstance(value, str) and value for value in values.values()):
        raise PublishError('The existing local AList configuration is incomplete')
    parsed = urlsplit(values['ALIST_URL'].rstrip('/'))
    if parsed.scheme != 'http' or parsed.netloc != '192.168.10.1:5244' or parsed.path or parsed.query or parsed.fragment:
        raise PublishError('The existing AList configuration does not match the approved publication service')
    return values['USERNAME'], values['PASSWORD']


def dav_url(path):
    return BASE + '/dav' + quote(path, safe='/')


def download_url(name):
    # Stable file pages let AList add its required expiring download signature.
    return BASE + quote(DESTINATION + '/' + name, safe='/')


def request(session, method, path, *, action, timeout=60, **kwargs):
    try:
        response = session.request(method, dav_url(path), timeout=(10, timeout), allow_redirects=False, **kwargs)
    except requests.RequestException:
        raise PublishError('Network request failed during ' + action) from None
    if not 200 <= response.status_code < 300:
        response.close()
        raise PublishError(action + ' returned HTTP ' + str(response.status_code))
    return response


def list_directory(session, path):
    body = b'<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/></d:prop></d:propfind>'
    with request(session, 'PROPFIND', path, action='listing ' + path,
                 headers={'Depth': '1', 'Content-Type': 'application/xml; charset=utf-8'}, data=body) as response:
        try:
            document = ET.fromstring(response.content)
        except ET.ParseError:
            raise PublishError('AList returned an invalid WebDAV directory listing') from None
    entries = []
    for item in document.findall('d:response', DAV):
        href = item.findtext('d:href', default='', namespaces=DAV)
        remote = unquote(urlsplit(href).path).rstrip('/')
        if remote.startswith('/dav/'):
            remote = remote[4:]
        prop = None
        for propstat in item.findall('d:propstat', DAV):
            status = propstat.findtext('d:status', default='', namespaces=DAV)
            if ' 200 ' in status:
                prop = propstat.find('d:prop', DAV)
                break
        if prop is None:
            continue
        size = prop.findtext('d:getcontentlength', default='0', namespaces=DAV)
        entries.append({
            'path': remote,
            'name': remote.rsplit('/', 1)[-1],
            'is_directory': prop.find('d:resourcetype/d:collection', DAV) is not None,
            'bytes': int(size) if size.isdigit() else 0,
        })
    root = next((item for item in entries if item['path'] == path.rstrip('/')), None)
    if root is None or not root['is_directory']:
        raise PublishError('The requested WebDAV path is not a usable directory: ' + path)
    return [item for item in entries if item['path'] != path.rstrip('/')]


def preflight(session):
    parent = list_directory(session, PARENT)
    destination = next((item for item in parent if item['path'] == DESTINATION), None)
    if destination and not destination['is_directory']:
        raise PublishError('The release destination conflicts with an existing file')
    existing = list_directory(session, DESTINATION) if destination else []
    result = {
        'service': BASE,
        'parent': PARENT,
        'parent_entries': [item['name'] for item in parent],
        'destination': DESTINATION,
        'destination_exists': destination is not None,
        'destination_entries': existing,
        'overwrite_names': [item['name'] for item in existing if item['name'] in ALLOWLIST],
        'directory_url': BASE + quote(DESTINATION, safe='/'),
        'planned_download_urls': [download_url(name) for name in INSTALLERS],
    }
    return result


def local_files(selected):
    names = list(dict.fromkeys(selected)) if selected else list(INSTALLERS) + ([NOTES] if (RELEASE / NOTES).is_file() else [])
    for name in names:
        if name not in ALLOWLIST:
            raise PublishError('A selected filename is outside the 2.4.1 publication allowlist')
    # Check the complete release even during retries, before creating any directory.
    for name in {*INSTALLERS, *names}:
        path = RELEASE / name
        if not path.is_file() or path.stat().st_size <= 0:
            raise PublishError('A release file is missing or empty: ' + name)
    return [(RELEASE / name, (RELEASE / name).stat().st_size) for name in names]


def save_receipt(receipt):
    receipt['updated_at_utc'] = datetime.now(timezone.utc).isoformat()
    (RELEASE / 'upload-receipt.json').write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def publish(session, files):
    check = preflight(session)
    if not check['destination_exists']:
        with request(session, 'MKCOL', DESTINATION, action='creating the release directory'):
            pass
    receipt = {
        'version': VERSION,
        'mode': 'direct-webdav',
        'destination': DESTINATION,
        'directory_url': check['directory_url'],
        'selected_files': [path.name for path, _ in files],
        'status': 'in-progress',
        'files': [],
    }
    save_receipt(receipt)
    for path, size in files:
        print('Uploading: ' + path.name, flush=True)
        try:
            if not path.is_file() or path.stat().st_size != size:
                raise PublishError('A prepared local release file changed before upload: ' + path.name)
            with path.open('rb') as stream:
                with request(session, 'PUT', DESTINATION + '/' + path.name, action='uploading ' + path.name,
                             timeout=600, data=stream, headers={'Content-Type': 'application/octet-stream'}) as response:
                    http_status = response.status_code
        except (PublishError, OSError) as error:
            detail = str(error) if isinstance(error, PublishError) else 'Could not read the prepared local release file'
            receipt['status'] = 'failed'
            receipt['failed_file'] = path.name
            receipt['error'] = detail
            save_receipt(receipt)
            raise PublishError(detail) from None
        receipt['files'].append({'name': path.name, 'bytes': size, 'http_status': http_status, 'url': download_url(path.name)})
        save_receipt(receipt)
        print('Uploaded: ' + path.name + ' (HTTP ' + str(http_status) + ')', flush=True)
    receipt['status'] = 'completed'
    save_receipt(receipt)
    print('Publication completed: ' + receipt['directory_url'])
    for item in receipt['files']:
        print(item['url'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--check', action='store_true', help='Read-only AList service and destination check')
    mode.add_argument('--publish', action='store_true', help='Directly upload the prepared local installers')
    parser.add_argument('--file', action='append', choices=ALLOWLIST, help='Retry only this allowlisted file (repeatable)')
    args = parser.parse_args()
    if args.check and args.file:
        raise PublishError('--file is only valid with --publish')
    files = local_files(args.file) if args.publish else None
    credentials = load_credentials()
    with requests.Session() as session:
        session.trust_env = False
        session.auth = credentials
        if args.check:
            print(json.dumps(preflight(session), ensure_ascii=False, indent=2))
        else:
            publish(session, files)


if __name__ == '__main__':
    try:
        main()
    except PublishError as error:
        print('Publication failed: ' + str(error), file=sys.stderr)
        sys.exit(1)
    except Exception:
        # Do not print exception repr, request headers, response bodies or config values.
        print('Publication failed: an unexpected local or service error occurred', file=sys.stderr)
        sys.exit(1)
