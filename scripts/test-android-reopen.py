"""Exercise Back -> launcher -> PassEPEE on an unlocked Android test device.

Install the build first. Use an empty vault with no enrolled biometrics so that
the launcher and the English or Chinese home page can be reached unattended.
"""

import argparse
import re
import subprocess
import sys
import time


RESUMED = re.compile(
    r"(?:topResumedActivity|mResumedActivity|ResumedActivity)\s*[:=]\s*"
    r"ActivityRecord\{(\w+)\s+u\d+\s+([^/\s]+)/[^\s}]+"
)
HOME_TITLES = ("你的账号库", "Your account vault")


def wait_for(check, description, timeout):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = check()
        if result:
            return result
        time.sleep(0.4)
    raise RuntimeError(f"Timed out waiting for {description}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True, help="test device serial from adb devices")
    parser.add_argument("--package", required=True, help="installed PassEPEE application ID")
    parser.add_argument("--adb", default="adb", help="path to Android SDK platform-tools adb")
    parser.add_argument("--rounds", type=int, default=20, help="number of warm reopens")
    parser.add_argument("--timeout", type=int, default=90, help="seconds to wait for each transition")
    args = parser.parse_args()
    if args.rounds < 1 or args.timeout < 1:
        parser.error("--rounds and --timeout must be positive")
    if not re.fullmatch(r"[A-Za-z]\w*(?:\.[A-Za-z]\w*)+", args.package, re.ASCII):
        parser.error("invalid Android application ID")

    def adb(*command, timeout=25):
        result = subprocess.run(
            [args.adb, "-s", args.serial, *command], stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout,
        )
        if result.returncode:
            raise RuntimeError(f"adb {' '.join(command[:3])} failed (exit {result.returncode}).")
        return result.stdout.decode("utf-8", errors="replace")

    def resumed(package):
        activities = adb("shell", "dumpsys", "activity", "activities")
        return next((record for record, owner in RESUMED.findall(activities) if owner == package), None)

    def home_is_ready():
        record = resumed(args.package)
        if record:
            hierarchy = adb("exec-out", "uiautomator", "dump", "/dev/tty")
            if any(title in hierarchy for title in HOME_TITLES):
                return record
        return None

    def launch(component):
        output = adb("shell", "am", "start", "-a", "android.intent.action.MAIN",
                     "-c", "android.intent.category.LAUNCHER", "-f", "0x10200000", "-n", component)
        if "Error" in output or "Exception" in output:
            raise RuntimeError("Android could not launch the requested application.")

    try:
        adb("wait-for-device", timeout=args.timeout)
        wait_for(lambda: adb("shell", "getprop", "sys.boot_completed").strip() == "1",
                 "the device to finish booting", args.timeout)
        resolver = adb("shell", "cmd", "package", "resolve-activity", "--brief",
                       "-a", "android.intent.action.MAIN", "-c", "android.intent.category.HOME")
        component = resolver.strip().splitlines()
        if not component or "/" not in component[-1]:
            raise RuntimeError("Set the default Home launcher on the test device before running this test.")
        launcher = component[-1].split("/", 1)[0]
        target = adb("shell", "cmd", "package", "resolve-activity", "--brief",
                     "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER",
                     "-p", args.package).strip().splitlines()
        if not target or not target[-1].startswith(args.package + "/"):
            raise RuntimeError("The selected package has no launcher activity.")
        adb("shell", "input", "keyevent", "KEYCODE_HOME")
        wait_for(lambda: resumed(launcher), "the system launcher", args.timeout)
        launch(target[-1])
        original_record = wait_for(home_is_ready, "the initial PassEPEE home page", args.timeout)
        original_pid = adb("shell", "pidof", args.package).strip()
        for current in range(1, args.rounds + 1):
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
            wait_for(lambda: resumed(launcher), f"the launcher after Back in round {current}", args.timeout)
            launch(target[-1])
            record = wait_for(home_is_ready, f"the PassEPEE home page in round {current}", args.timeout)
            if record != original_record or adb("shell", "pidof", args.package).strip() != original_pid:
                raise RuntimeError(f"Round {current} recreated the root Activity or changed the process.")
            print(f"Round {current}/{args.rounds} passed.", flush=True)
    except (OSError, subprocess.TimeoutExpired, RuntimeError) as error:
        sys.exit(str(error))


if __name__ == "__main__":
    main()
