"""Isolated release bookkeeping tests; never builds, signs or uploads."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock

SPEC = importlib.util.spec_from_file_location('passepee_release', Path(__file__).with_name('release.py'))
release = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(release)


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def put(self, name, value):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(value, encoding='utf-8')
        return path

    def manifests(self):
        for name in ('package.json', 'src-tauri/tauri.conf.json'):
            self.put(name, json.dumps({'version': '1.2.3', 'dependencies': {'other': '1.2.3'}}))
        self.put('package-lock.json', json.dumps({'version': '1.2.3', 'packages': {
            '': {'version': '1.2.3'}, 'node_modules/other': {'version': '1.2.3'}}}))
        self.put('src-tauri/Cargo.toml', '[package]\nname = "passepee"\nversion = "1.2.3"\n'
                 '\n[dependencies.other]\nversion = "1.2.3"\n')
        self.put('src-tauri/Cargo.lock', '[[package]]\nname = "passepee"\nversion = "1.2.3"\n'
                 '\n[[package]]\nname = "other"\nversion = "1.2.3"\n')

    def snapshot(self):
        return {path.relative_to(self.root): path.read_bytes()
                for path in self.root.rglob('*') if path.is_file()}

    def test_sync_updates_only_application_versions(self):
        self.manifests()
        release.sync_versions(self.root, '2.4.2')
        for name in ('package.json', 'src-tauri/tauri.conf.json', 'package-lock.json'):
            self.assertEqual(release.read_json(self.root / name)['version'], '2.4.2')
        lock = release.read_json(self.root / 'package-lock.json')['packages']
        self.assertEqual(lock['']['version'], '2.4.2')
        self.assertEqual(lock['node_modules/other']['version'], '1.2.3')
        self.assertEqual(release.read_json(self.root / 'package.json')['dependencies']['other'], '1.2.3')
        for name in ('Cargo.toml', 'Cargo.lock'):
            text = (self.root / 'src-tauri' / name).read_text(encoding='utf-8')
            self.assertEqual(text.count('version = "2.4.2"'), 1)
            self.assertEqual(text.count('version = "1.2.3"'), 1)

    def test_missing_application_metadata_never_partially_edits(self):
        for invalid in ('cargo-lock', 'cargo-package-version', 'npm-root'):
            with self.subTest(invalid=invalid):
                self.manifests()
                if invalid == 'cargo-lock':
                    self.put('src-tauri/Cargo.lock', '[[package]]\nname = "other"\nversion = "1.2.3"\n')
                elif invalid == 'cargo-package-version':
                    self.put('src-tauri/Cargo.toml', '[package]\nname = "passepee"\n'
                             '\n[dependencies.other]\nversion = "1.2.3"\n')
                else:
                    self.put('package-lock.json', '{"version":"1.2.3","packages":{}}')
                original = self.snapshot()
                with self.assertRaises((release.ReleaseError, KeyError)):
                    release.sync_versions(self.root, '2.4.2')
                self.assertEqual(self.snapshot(), original)

    def test_fingerprint_includes_untracked_source_but_not_android_native_outputs(self):
        baseline = release.source_fingerprint(self.root)
        source = self.put('src/untracked.ts', 'export const value = 1')
        added = release.source_fingerprint(self.root)
        self.assertNotEqual(added, baseline)
        self.put('src-tauri/gen/android/app/src/main/jniLibs/arm64-v8a/metadata.txt', 'generated')
        self.assertEqual(release.source_fingerprint(self.root), added)
        self.put('src-tauri/gen/android/app/src/main/assets/tauri.conf.json', '{"version":"generated"}')
        self.assertEqual(release.source_fingerprint(self.root), added)
        source.write_text('export const value = 2', encoding='utf-8')
        self.assertNotEqual(release.source_fingerprint(self.root), added)

    def test_tauri_cargo_line_endings_do_not_invalidate_finished_builds(self):
        manifest = self.put('src-tauri/Cargo.toml', '[package]\nversion = "2.4.2"\n')
        before = release.source_fingerprint(self.root)
        manifest.write_bytes(b'[package]\r\nversion = "2.4.2"\r\n')
        self.assertEqual(release.source_fingerprint(self.root), before)
        manifest.write_bytes(b'[package]\r\nversion = "2.4.3"\r\n')
        self.assertNotEqual(release.source_fingerprint(self.root), before)

    def test_changed_missing_or_empty_outputs_cannot_be_reused(self):
        output = self.put('installer.exe', 'first output')
        step = {'outputs': release.file_records([output])}
        self.assertTrue(release.reusable(step))
        output.write_text('changed output with another length', encoding='utf-8')
        self.assertFalse(release.reusable(step))
        output.unlink()
        self.assertFalse(release.reusable(step))
        self.assertFalse(release.reusable({}))
        self.put('installer.exe', '')
        with self.assertRaises(release.ReleaseError):
            release.file_records([output])

    def test_upload_only_requires_explicit_publish(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as error:
            release.main(['--upload-only'])
        self.assertEqual(error.exception.code, 2)

    def test_resume_reuses_successes_and_rebuilds_after_untracked_source_changes(self):
        self.manifests()
        source = self.put('src/untracked.ts', 'export const value = 1')
        called = []
        fail_android = True

        def fake_run(name, commands, release_dir, env):
            nonlocal fail_android
            called.append(name)
            if name == 'frontend':
                self.put('dist/index.html', '<html>fresh app</html>')
            elif name == 'windows':
                for filename in ('PassEPEE_2.4.2_x64-setup.exe', 'PassEPEE_2.4.2_x64_en-US.msi'):
                    self.put(str(release_dir.relative_to(self.root) / filename), 'fake installer')
            elif name == 'android':
                if fail_android:
                    fail_android = False
                    raise release.ReleaseError('simulated Android build failure')
                self.put('src-tauri/gen/android/app/build/outputs/apk/universal/release/'
                         'app-universal-release-unsigned.apk', 'fake unsigned APK')
            elif name == 'sign':
                self.put(str(release_dir.relative_to(self.root) / 'PassEPEE_密码管理_2.4.2_安卓.apk'), 'fake signed APK')
            else:
                self.fail('Unexpected stage: ' + name)

        def fake_preflight(command, **kwargs):
            self.assertEqual(command[-1], '-CheckConfigurationOnly')
            return mock.Mock(returncode=0)

        with mock.patch.object(release, 'ROOT', self.root), \
                mock.patch.object(release, 'environment', return_value={'NDK_HOME': str(self.root)}), \
                mock.patch.object(release.shutil, 'which', return_value='fake-tool'), \
                mock.patch.object(release, 'run_commands', side_effect=fake_run), \
                mock.patch.object(release.subprocess, 'run', side_effect=fake_preflight), \
                contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(release.ReleaseError, 'simulated Android'):
                release.main(['--version', '2.4.2'])
            self.assertEqual(called, ['frontend', 'windows', 'android'])
            called.clear()
            self.assertEqual(release.main(['--resume']), 0)
            self.assertEqual(called, ['android', 'sign'])
            called.clear()
            source.write_text('export const value = 2', encoding='utf-8')
            self.assertEqual(release.main(['--resume']), 0)
            self.assertEqual(called, ['frontend', 'windows', 'android', 'sign'])


if __name__ == '__main__':
    unittest.main()
