"""Build, sign and optionally publish PassEPEE. Run with --help for examples."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time


ROOT = Path(__file__).resolve().parents[1]
HELPERS = ROOT / 'scripts' / 'release'


class ReleaseError(Exception):
    pass


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def write_json(path, value):
    temporary = path.with_name(path.name + '.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    temporary.replace(path)


def validate_version(value):
    if not re.fullmatch(r'(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)', value):
        raise ReleaseError('Version must be three numbers, for example 2.4.2.')
    major, minor, patch = map(int, value.split('.'))
    if major > 255 or minor > 255 or patch > 999:
        raise ReleaseError('Version exceeds the shared Windows/Android version range.')
    return value


def sync_versions(root, version):
    """Prepare every edit first; never replace dependency versions with a global substitution."""
    edits = {}
    for name in ('package.json', 'package-lock.json', 'src-tauri/tauri.conf.json'):
        path = root / name
        data = read_json(path)
        changed = data['version'] != version
        data['version'] = version
        if name == 'package-lock.json':
            changed |= data['packages']['']['version'] != version
            data['packages']['']['version'] = version
        if changed:
            edits[path] = json.dumps(data, ensure_ascii=False, indent=2) + '\n'
    for name, pattern in (
        ('src-tauri/Cargo.toml', r'(?ms)(^\[package\][ \t]*\n(?:(?!^\[).)*?^version[ \t]*=[ \t]*")[^"]+(")'),
        ('src-tauri/Cargo.lock', r'(?m)(^name = "passepee"\r?\nversion = ")[^"]+(")'),
    ):
        path = root / name
        original = path.read_text(encoding='utf-8')
        updated, count = re.subn(pattern, lambda match: match[1] + version + match[2], original)
        if count != 1:
            raise ReleaseError('Could not locate the application version in ' + name)
        if updated != original:
            edits[path] = updated
    for path, content in edits.items():
        path.write_text(content, encoding='utf-8')


def source_fingerprint(root):
    """Small source-only digest makes resume reject stale builds, including untracked source."""
    paths = set()
    for directory in ('src', 'public', 'src-tauri/src', 'src-tauri/icons', 'src-tauri/capabilities',
                      'src-tauri/gen/android/app/src', 'src-tauri/gen/android/buildSrc/src'):
        base = root / directory
        if base.exists():
            paths.update(path for path in base.rglob('*') if path.is_file()
                         and 'jniLibs' not in path.parts and path.suffix not in ('.so', '.log')
                         and path.relative_to(root).as_posix() != 'src-tauri/gen/android/app/src/main/assets/tauri.conf.json')
    for pattern in ('package*.json', 'pnpm-lock.yaml', 'index.html', 'vite.config.*', 'tsconfig*.json',
                    'src-tauri/Cargo.*', 'src-tauri/build.rs', 'src-tauri/tauri*.json',
                    'src-tauri/gen/android/*.kts', 'src-tauri/gen/android/gradle.properties',
                    'src-tauri/gen/android/app/build.gradle.kts',
                    'src-tauri/gen/android/buildSrc/build.gradle.kts',
                    'src-tauri/gen/android/gradle/wrapper/gradle-wrapper.properties'):
        paths.update(path for path in root.glob(pattern) if path.is_file())
    digest = hashlib.sha256()
    for path in sorted(paths):
        digest.update(path.relative_to(root).as_posix().encode('utf-8') + b'\0')
        content = path.read_bytes()
        # Tauri rewrites Cargo.toml with LF; Windows version sync writes CRLF.
        # These manifests carry the same build inputs under either line ending.
        if path.relative_to(root).as_posix() in ('src-tauri/Cargo.toml', 'src-tauri/Cargo.lock'):
            content = content.replace(b'\r\n', b'\n')
        digest.update(content)
    return digest.hexdigest()


def file_records(paths):
    records = []
    for path in paths:
        path = path.resolve()
        if not path.is_file() or path.stat().st_size == 0:
            raise ReleaseError('Missing or empty output: ' + str(path))
        info = path.stat()
        records.append({'path': str(path), 'bytes': info.st_size, 'mtime_ns': info.st_mtime_ns})
    if not records:
        raise ReleaseError('No build outputs were produced.')
    return records


def reusable(step):
    try:
        records = step['outputs']
        return bool(records) and file_records([Path(item['path']) for item in records]) == records
    except (KeyError, OSError, ReleaseError):
        return False


def environment():
    env = dict(os.environ)
    preferred_jdk = Path(r'C:\CodingApps\Java\OpenJdk')
    env['JAVA_HOME'] = env.get('PASSEPEE_JAVA_HOME') or (
        str(preferred_jdk) if preferred_jdk.is_dir() else env.get('JAVA_HOME', ''))
    env['ANDROID_HOME'] = env.get('ANDROID_HOME') or str(Path(env.get('LOCALAPPDATA', '')) / 'Android/Sdk')
    env['NDK_HOME'] = env.get('NDK_HOME') or str(Path(env['ANDROID_HOME']) / 'ndk/26.1.10909125')
    env['PATH'] = os.pathsep.join((str(Path(env['JAVA_HOME']) / 'bin'),
                                 str(Path(env['ANDROID_HOME']) / 'platform-tools'), env.get('PATH', '')))
    env['PYTHONIOENCODING'] = 'utf-8'
    return env


def run_commands(name, commands, release_dir, env):
    log = release_dir / 'logs' / (name + '.log')
    log.parent.mkdir(exist_ok=True)
    started = time.monotonic()
    print('Running ' + name + ' ...  Log: ' + str(log.relative_to(ROOT)), flush=True)
    with log.open('w', encoding='utf-8') as stream:
        for command in commands:
            result = subprocess.run(command, cwd=ROOT, env=env, stdout=stream, stderr=subprocess.STDOUT)
            if result.returncode:
                stream.flush()
                tail = log.read_text(encoding='utf-8', errors='replace').splitlines()[-18:]
                print('\n'.join(tail), file=sys.stderr)
                raise ReleaseError(name + ' failed. Fix the error, then rerun with --resume.')
    print('Completed ' + name + ' (' + str(round(time.monotonic() - started, 1)) + 's)', flush=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, epilog=(
        'Full release: pnpm release --version 2.4.2 --publish\n'
        'Retry: pnpm release --resume --publish\n'
        'Upload existing installers: pnpm release --upload-only --publish'),
        formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--version', help='Synchronize app versions before building; defaults to tauri.conf.json')
    parser.add_argument('--platform', choices=('all', 'windows', 'android'), default='all')
    parser.add_argument('--publish', action='store_true', help='Upload completed installers to AList')
    parser.add_argument('--resume', action='store_true', help='Reuse unchanged successful stages and resume failed uploads')
    parser.add_argument('--upload-only', action='store_true', help='Verify and upload existing installers, without rebuilding')
    parser.add_argument('--check', action='store_true', help='Check tools/configuration and show the plan; do not change files')
    args = parser.parse_args(argv)
    if args.upload_only and not args.publish:
        parser.error('--upload-only requires --publish')
    current = read_json(ROOT / 'src-tauri/tauri.conf.json')['version']
    version = validate_version(args.version or current)
    release_dir = ROOT / 'artifacts/releases' / version
    env = environment()
    pnpm = shutil.which('pnpm.cmd') or shutil.which('pnpm')
    shell = shutil.which('pwsh') or shutil.which('powershell')
    if not shell or not pnpm or not shutil.which('cargo'):
        raise ReleaseError('pnpm, Cargo and PowerShell are required. See BUILD.md.')
    android = args.platform in ('all', 'android')
    windows = args.platform in ('all', 'windows')
    if android and not args.upload_only and not Path(env['NDK_HOME']).is_dir():
        raise ReleaseError('Android NDK directory is missing: ' + env['NDK_HOME'])
    ps = [shell, '-NoProfile', '-NonInteractive', '-File']
    common = ['-RepoRoot', str(ROOT), '-ReleaseDir', str(release_dir), '-Version', version]
    sign = ps + [str(HELPERS / 'sign_android.ps1')] + common
    verify_windows = ps + [str(HELPERS / 'verify_windows.ps1')] + common
    upload = [sys.executable, str(HELPERS / 'upload.py'), '--repo-root', str(ROOT),
              '--release-dir', str(release_dir), '--version', version, '--platform', args.platform]
    if args.resume:
        upload.append('--resume')
    stages = ([] if args.upload_only else ['frontend'] + (['windows'] if windows else []) +
              (['android', 'sign'] if android else [])) + (['upload'] if args.publish else [])
    print('PassEPEE ' + version + ' | ' + args.platform + ' | ' + (' -> '.join(stages)), flush=True)
    if args.upload_only and version != current:
        raise ReleaseError('--upload-only must use the current application version.')
    if args.check:
        if args.upload_only:
            checks = ([verify_windows + ['-VerifyOnly']] if windows else []) + ([sign + ['-VerifyOnly']] if android else [])
            for command in checks:
                if subprocess.run(command, cwd=ROOT, env=env, capture_output=True).returncode:
                    raise ReleaseError('Existing installer verification failed. Run the matching helper with -VerifyOnly.')
            print('Existing installers verified.')
        elif android:
            result = subprocess.run(sign + ['-CheckConfigurationOnly'], cwd=ROOT, env=env)
            if result.returncode:
                raise ReleaseError('Android signing configuration check failed.')
        if args.publish:
            # This only reads credentials and the destination directory; no remote writes.
            result = subprocess.run(upload + ['--check'], cwd=ROOT, env=env)
            if result.returncode:
                raise ReleaseError('AList configuration check failed.')
        print('Check passed. No versions, builds, signatures or uploads were changed.')
        return 0
    if android and not args.upload_only:
        result = subprocess.run(sign + ['-CheckConfigurationOnly'], cwd=ROOT, env=env, capture_output=True)
        if result.returncode:
            raise ReleaseError('Android signing configuration is unavailable. Run pnpm release --check.')
    if args.publish:
        result = subprocess.run(upload + ['--check-config'], cwd=ROOT, env=env, capture_output=True)
        if result.returncode:
            raise ReleaseError('AList local configuration is unavailable. Run pnpm release --check --publish.')
    if not args.upload_only:
        sync_versions(ROOT, version)
    release_dir.mkdir(parents=True, exist_ok=True)
    state_path = release_dir / 'release-state.json'
    fingerprint = source_fingerprint(ROOT)
    try:
        state = read_json(state_path) if args.resume and state_path.exists() else {}
    except (ValueError, OSError):
        state = {}
    if state.get('source') != fingerprint or state.get('version') != version:
        state = {'version': version, 'source': fingerprint, 'steps': {}}

    def stage(name, commands, outputs, invalidates=()):
        recipe = hashlib.sha256(json.dumps(commands).encode('utf-8'))
        for command in commands:
            for argument in command:
                if str(argument).endswith('.ps1') and Path(argument).is_file():
                    recipe.update(Path(argument).read_bytes())
        recipe = recipe.hexdigest()
        previous = state['steps'].get(name, {})
        if args.resume and previous.get('recipe') == recipe and reusable(previous):
            print('Reusing ' + name, flush=True)
            return
        state['steps'].pop(name, None)
        for dependent in invalidates:
            state['steps'].pop(dependent, None)
        write_json(state_path, state)
        run_commands(name, commands, release_dir, env)
        state['steps'][name] = {'outputs': file_records(outputs()), 'recipe': recipe,
                                'completed_at': datetime.now(timezone.utc).isoformat()}
        write_json(state_path, state)

    exe = release_dir / ('PassEPEE_' + version + '_x64-setup.exe')
    msi = release_dir / ('PassEPEE_' + version + '_x64_en-US.msi')
    apk = release_dir / ('PassEPEE_密码管理_' + version + '_安卓.apk')
    unsigned = ROOT / 'src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk'
    if args.upload_only:
        commands = ([verify_windows + ['-VerifyOnly']] if windows else []) + ([sign + ['-VerifyOnly']] if android else [])
        run_commands('verify-existing', commands, release_dir, env)
    else:
        config = release_dir / 'build-config.json'
        write_json(config, {'build': {'beforeBuildCommand': ''}})
        stage('frontend', [[pnpm, 'build']], lambda: sorted(path for path in (ROOT / 'dist').rglob('*') if path.is_file()),
              ('windows', 'android', 'sign', 'upload'))
        if windows:
            stage('windows', [[pnpm, 'exec', 'tauri', 'build', '--config', str(config), '--ci'], verify_windows],
                  lambda: [exe, msi], ('upload',))
        if android:
            stage('android', [[pnpm, 'exec', 'tauri', 'android', 'build', '--apk', '--config', str(config), '--ci']],
                  lambda: [unsigned], ('sign', 'upload'))
            stage('sign', [sign], lambda: [apk], ('upload',))
    if args.publish:
        if not args.upload_only and source_fingerprint(ROOT) != fingerprint:
            raise ReleaseError('Source changed during the build. Rerun with --resume before publishing.')
        # The upload helper preserves successful-file receipts for --resume retries.
        run_commands('upload', [upload], release_dir, env)
        receipt = read_json(release_dir / 'upload-receipt.json')
        if receipt.get('status') != 'completed':
            raise ReleaseError('Upload did not complete; see upload-receipt.json.')
        print('Published: ' + receipt['directory_url'], flush=True)
    else:
        print('Installers ready: ' + str(release_dir), flush=True)
    return 0


if __name__ == '__main__':
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
    try:
        sys.exit(main())
    except (ReleaseError, OSError, ValueError) as error:
        print('Release failed: ' + str(error), file=sys.stderr)
        sys.exit(1)
