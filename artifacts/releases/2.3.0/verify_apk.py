import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import zipfile
from pathlib import Path

apk = Path(sys.argv[1]).resolve()
sdk = Path(os.environ.get('ANDROID_HOME', 'C:/Users/luo/AppData/Local/Android/Sdk'))
build_tools = sdk / 'build-tools/36.0.0'
expected_abis = {'arm64-v8a', 'armeabi-v7a', 'x86', 'x86_64'}
expected_certificate = 'ba986121802b1519fb01624041cc35c0138feede23892432f84875cbabe36e68'


def command(arguments):
    result = subprocess.run([str(value) for value in arguments], capture_output=True,
                            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0), timeout=120)
    if result.returncode:
        raise RuntimeError('APK validation command failed: ' + Path(arguments[0]).name)
    return result.stdout.decode('utf-8', errors='replace')


badging = command([build_tools / 'aapt2.exe', 'dump', 'badging', apk])
package = re.search(r"package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'", badging)
if not package or package.groups() != ('com.pc.pmsdev', '2003000', '2.3.0'):
    raise RuntimeError('Unexpected Android package or version')
if not re.search(r"(?:minSdkVersion|sdkVersion):'24'", badging):
    raise RuntimeError('Unexpected Android minimum SDK')

libraries = []
with zipfile.ZipFile(apk) as archive:
    for name in archive.namelist():
        if not name.startswith('lib/') or not name.endswith('.so'):
            continue
        with archive.open(name) as stream:
            header = stream.read(64)
            if header[:4] != b'\x7fELF':
                raise RuntimeError('Invalid ELF library')
            wide = header[4] == 2
            order = '<' if header[5] == 1 else '>'
            phoff = struct.unpack_from(order + ('Q' if wide else 'I'), header, 32 if wide else 28)[0]
            size, count = struct.unpack_from(order + 'HH', header, 54 if wide else 42)
            stream.seek(phoff)
            headers = stream.read(size * count)
        loads, relro = [], []
        for i in range(count):
            item = headers[i * size:(i + 1) * size]
            kind = struct.unpack_from(order + 'I', item, 0)[0]
            fmt = order + ('Q' if wide else 'I')
            offset = struct.unpack_from(fmt, item, 8 if wide else 4)[0]
            address = struct.unpack_from(fmt, item, 16 if wide else 8)[0]
            memory = struct.unpack_from(fmt, item, 40 if wide else 20)[0]
            alignment = struct.unpack_from(fmt, item, 48 if wide else 28)[0]
            if kind == 1:
                if alignment < 16384 or (address - offset) % 16384:
                    raise RuntimeError('ELF LOAD segment is not 16 KB compatible: ' + name)
                loads.append({'address': address, 'memoryBytes': memory, 'alignment': alignment})
            elif kind == 0x6474e552:
                relro.append((address, memory))
        if not loads:
            raise RuntimeError('Missing ELF LOAD segments')
        for address, memory in relro:
            end = address + memory
            if end % 16384 and not any(load['address'] <= address and load['address'] + load['memoryBytes'] == end for load in loads):
                raise RuntimeError('ELF RELRO segment is not 16 KB compatible: ' + name)
        libraries.append({'name': name, 'abi': name.split('/')[1], 'loadAlignment': min(load['alignment'] for load in loads), 'relro16KB': True})
if {library['abi'] for library in libraries} != expected_abis:
    raise RuntimeError('Universal APK is missing an ABI')

command([build_tools / 'zipalign.exe', '-c', '-P', '16', '4', apk])
signature = command([shutil.which('java') or 'java', '-jar', build_tools / 'lib/apksigner.jar', 'verify', '--verbose', '--print-certs', apk])
certificate = re.search(r'Signer #1 certificate SHA-256 digest:\s*([a-fA-F0-9]{64})', signature)
if not certificate or certificate.group(1).lower() != expected_certificate:
    raise RuntimeError('APK signing certificate differs from the previous release')
report = {'package': package.group(1), 'versionCode': int(package.group(2)), 'versionName': package.group(3),
          'minSdk': 24, 'zipAlignment16KB': True, 'signatureVerified': True,
          'certificateSha256': certificate.group(1).lower(), 'libraries': libraries,
          'sha256': hashlib.sha256(apk.read_bytes()).hexdigest(), 'bytes': apk.stat().st_size}
(Path(__file__).parent / 'apk-verification.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
print(json.dumps(report))
