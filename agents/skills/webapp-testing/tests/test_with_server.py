import os
from pathlib import Path
import shlex
import signal
import socket
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
HELPER = ROOT / "scripts" / "with_server.py"


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def python(code):
    return shlex.join([sys.executable, "-c", code])


def server(number, pidfile=None, stubborn=False, child=False):
    code = "import os,socket,signal,time,subprocess,sys;"
    if pidfile:
        code += f"open({str(pidfile)!r},'a').write(str(os.getpid())+'\\n');"
    if stubborn:
        code += "signal.signal(signal.SIGTERM,signal.SIG_IGN);"
    if child:
        child_code = (
            "import os,signal,time;"
            "signal.signal(signal.SIGTERM,signal.SIG_IGN);"
            f"open({str(pidfile)!r},'a').write(str(os.getpid())+'\\n');time.sleep(60)"
        )
        code += f"subprocess.Popen([sys.executable,'-c',{child_code!r}]);"
    code += f"s=socket.socket();s.bind(('127.0.0.1',{number}));s.listen();time.sleep(60)"
    return python(code)


def wait_file(path, count=1):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        if path.exists() and len(path.read_text().splitlines()) >= count:
            return
        time.sleep(0.02)
    raise AssertionError(f"Missing PID file: {path}")


def alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    # Orphan zombies cannot serve ports or execute; PID 1 may reap them asynchronously.
    stat = Path(f"/proc/{pid}/stat")
    if stat.exists() and stat.read_text().split(") ")[1].startswith("Z"):
        return False
    return True


@unittest.skipUnless(os.name == "posix", "POSIX process groups required")
class ServerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.pids = Path(self.temp.name) / "pids"

    def run_helper(self, arguments, command=None):
        return subprocess.run(
            [sys.executable, str(HELPER), *arguments, "--", *(command or [sys.executable, "-c", "pass"])],
            capture_output=True, text=True, timeout=15,
        )

    def assert_clean(self):
        wait_file(self.pids)
        for pid in map(int, self.pids.read_text().splitlines()):
            self.assertFalse(alive(pid), f"PID {pid} still running")

    def test_help(self):
        result = subprocess.run([sys.executable, str(HELPER), "--help"], capture_output=True)
        self.assertEqual(result.returncode, 0)

    def test_validation(self):
        cases = [
            ["--server", " ", "--port", "12345"],
            ["--server", "true", "--port", "0"],
            ["--server", "true", "--port", "65536"],
            ["--server", "true", "--port", "x"],
            ["--server", "true", "--port", "12345", "--port", "12346"],
            ["--server", "true", "--server", "true", "--port", "12345", "--port", "12345"],
        ]
        cases += [["--server", "true", "--port", "12345", "--timeout", value] for value in ("0", "-1", "nan", "inf")]
        for args in cases:
            with self.subTest(args=args):
                self.assertEqual(self.run_helper(args).returncode, 2)
        result = subprocess.run([sys.executable, str(HELPER), "--server", "true", "--port", "12345", "--"], capture_output=True)
        self.assertEqual(result.returncode, 2)

    def test_success_and_nonzero_and_argv(self):
        for code in (0, 7):
            number = port()
            result = self.run_helper(["--server", server(number, self.pids), "--port", str(number)],
                                     [sys.executable, "-c", f"import sys;assert sys.argv[1]=='a ; b';sys.exit({code})", "a ; b"])
            self.assertEqual(result.returncode, code, result.stderr)
            self.assert_clean()
            self.pids.unlink()

    def test_multiple_servers(self):
        first, second = port(), port()
        while second == first:
            second = port()
        result = self.run_helper([
            "--server", server(first, self.pids), "--port", str(first),
            "--server", server(second, self.pids), "--port", str(second),
        ])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(self.pids.read_text().splitlines()), 2)
        self.assert_clean()

    def test_occupied_port_untouched_and_no_server_started(self):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            sock.listen()
            result = self.run_helper(["--server", server(port(), self.pids), "--port", str(sock.getsockname()[1])])
            self.assertEqual(result.returncode, 1)
            self.assertIn("already occupied", result.stderr)
            self.assertFalse(self.pids.exists())
            with socket.create_connection(sock.getsockname(), timeout=1):
                pass

    def test_early_exit_and_later_failure(self):
        for later in (False, True):
            args = []
            if later:
                first = port()
                args += ["--server", server(first, self.pids), "--port", str(first)]
            args += ["--server", python("raise SystemExit(3)"), "--port", str(port())]
            result = self.run_helper(args)
            self.assertEqual(result.returncode, 1)
            self.assertIn("exited early", result.stderr)
            if later:
                self.assert_clean()

    def test_timeout_and_missing_verification(self):
        sleeper = python(f"import os,time;open({str(self.pids)!r},'w').write(str(os.getpid()));time.sleep(60)")
        result = self.run_helper(["--server", sleeper, "--port", str(port()), "--timeout", "0.3"])
        self.assertEqual(result.returncode, 1)
        self.assertIn("not listening", result.stderr)
        self.assert_clean()
        self.pids.unlink()
        number = port()
        result = self.run_helper(["--server", server(number, self.pids), "--port", str(number)], ["/no/such/verification-command"])
        self.assertEqual(result.returncode, 1)
        self.assert_clean()

    def test_high_volume_output(self):
        number = port()
        noisy = python("import sys;sys.stdout.write('x'*262144);sys.stdout.flush()") + "; " + server(number, self.pids)
        result = self.run_helper(["--server", noisy, "--port", str(number)])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertGreaterEqual(len(result.stdout), 262144)
        self.assert_clean()

    def test_stubborn_descendants(self):
        number = port()
        result = self.run_helper(["--server", server(number, self.pids, stubborn=True, child=True), "--port", str(number)],
                                 [sys.executable, "-c", "import time;time.sleep(0.2)"])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(self.pids.read_text().splitlines()), 2)
        self.assert_clean()

    def test_signal_during_process_creation_and_registration(self):
        for sig in (signal.SIGINT, signal.SIGTERM):
            for target in (1, 2):
                for method in ("_execute_child", "__init__"):
                    with self.subTest(sig=sig, launch=target, method=method):
                        self.pids.unlink(missing_ok=True)
                        number = port()
                        # Inject after the OS child exists, both inside Popen and at its return boundary.
                        harness = textwrap.dedent(f"""
                            import os, runpy, signal, subprocess, sys
                            helper = runpy.run_path({str(HELPER)!r})
                            original = getattr(subprocess.Popen, {method!r})
                            launches = 0
                            def launch(self, *args, **kwargs):
                                global launches
                                original(self, *args, **kwargs)
                                launches += 1
                                with open({str(self.pids)!r}, 'a') as pids:
                                    pids.write(str(self.pid) + '\\n')
                                if launches == {target}:
                                    os.kill(os.getpid(), {int(sig)})
                            setattr(subprocess.Popen, {method!r}, launch)
                            sys.exit(helper['main'](sys.argv[1:]))
                        """)
                        log = Path(self.temp.name) / "interruption.log"
                        try:
                            with log.open("w") as output:
                                result = subprocess.run([
                                    sys.executable, "-c", harness,
                                    "--server", "exec " + server(number), "--port", str(number),
                                    "--", sys.executable, "-c", "import time;time.sleep(60)",
                                ], stdout=output, stderr=subprocess.STDOUT, timeout=10)
                            self.assertEqual(result.returncode, 128 + sig, log.read_text())
                            self.assertIn(f"Interrupted by signal {sig}", log.read_text())
                            self.assertEqual(len(self.pids.read_text().splitlines()), target)
                            self.assert_clean()
                            with socket.socket() as sock:
                                self.assertNotEqual(sock.connect_ex(("127.0.0.1", number)), 0, "Server port leaked")
                        finally:
                            # Keep a broken helper from leaving the deliberately injected children behind.
                            if self.pids.exists():
                                for pid in map(int, self.pids.read_text().splitlines()):
                                    try:
                                        os.killpg(pid, signal.SIGKILL)
                                    except ProcessLookupError:
                                        pass

    def test_signal_during_startup_and_verification(self):
        for sig in (signal.SIGINT, signal.SIGTERM):
            for starting in (True, False):
                with self.subTest(sig=sig, starting=starting):
                    self.pids.unlink(missing_ok=True)
                    marker = Path(self.temp.name) / "verification"
                    marker.unlink(missing_ok=True)
                    number = port()
                    command = server(number, self.pids)
                    if starting:
                        command = python(f"import os,time;open({str(self.pids)!r},'w').write(str(os.getpid()));time.sleep(60)")
                    verification = [sys.executable, "-c", f"import os,time;open({str(marker)!r},'w').write(str(os.getpid()));time.sleep(60)"]
                    process = subprocess.Popen(
                        [sys.executable, str(HELPER), "--server", command, "--port", str(number), "--", *verification],
                        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                    )
                    try:
                        wait_file(self.pids if starting else marker)
                        process.send_signal(sig)
                        out, err = process.communicate(timeout=10)
                        self.assertEqual(process.returncode, 128 + sig, out + err)
                        self.assert_clean()
                        if not starting:
                            self.assertFalse(alive(int(marker.read_text())))
                    finally:
                        if process.poll() is None:
                            process.kill()
                            process.wait()


if __name__ == "__main__":
    unittest.main()
