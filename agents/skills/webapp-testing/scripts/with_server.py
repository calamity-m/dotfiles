#!/usr/bin/env python3
# Adapted from anthropics/skills webapp-testing at b9e19e6f44773509fbdd7001d77ff41a49a486c1.
# Changed: validation, process-group ownership, bounded cleanup, and signal handling.
# Licensed under Apache-2.0; see ../LICENSE.txt.
"""Run a command with temporary local servers (POSIX only)."""

import argparse
import math
import os
import signal
import socket
import subprocess
import sys
import time


class Interrupted(BaseException):
    def __init__(self, signum):
        self.signum = signum


class Interruptions:
    def __init__(self):
        self.deferred = False
        self.pending = None

    def __call__(self, signum, _frame):
        if self.deferred:
            if self.pending is None:
                self.pending = signum
        else:
            raise Interrupted(signum)

    def start(self, processes, *args, **kwargs):
        # Popen can create a child before returning; register it before honoring signals.
        self.deferred = True
        try:
            process = subprocess.Popen(*args, start_new_session=True, **kwargs)
            processes.append(process)
        finally:
            self.deferred = False
            if self.pending is not None:
                raise Interrupted(self.pending)
        return process


def listening(port):
    for host in ("127.0.0.1", "::1"):
        try:
            with socket.create_connection((host, port), timeout=0.1):
                return True
        except OSError:
            pass
    return False


def wait_ready(process, port, timeout):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"Server on port {port} exited early ({process.returncode})")
        if listening(port):
            return
        time.sleep(min(0.05, max(0, deadline - time.monotonic())))
    raise RuntimeError(f"Server on port {port} was not listening within {timeout:g}s")


def cleanup(processes):
    # Leaders may have exited while shell/npm descendants still own their groups.
    def send(process, sig):
        try:
            os.killpg(process.pid, sig)
        except ProcessLookupError:
            pass

    for process in reversed(processes):
        send(process, signal.SIGTERM)
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline:
        alive = False
        for process in processes:
            process.poll()
            try:
                os.killpg(process.pid, 0)
                alive = True
            except ProcessLookupError:
                pass
        if not alive:
            break
        time.sleep(0.05)
    for process in reversed(processes):
        send(process, signal.SIGKILL)
    for process in processes:
        process.wait(timeout=2)


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Run trusted shell servers, wait for TCP ports, then run argv; POSIX only.",
        epilog="Existing server? Run your verification command directly. TCP readiness is not UI readiness.",
    )
    parser.add_argument("--server", action="append", required=True, help="Trusted shell command (repeatable)")
    parser.add_argument("--port", action="append", type=int, required=True, help="Matching localhost port (repeatable)")
    parser.add_argument("--timeout", type=float, default=30, help="Positive seconds per server (default: 30)")
    parser.add_argument("command", nargs=argparse.REMAINDER, help="-- COMMAND [ARGS...] (no shell)")
    args = parser.parse_args(argv)
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if os.name != "posix":
        parser.error("POSIX process groups are required; Windows is not supported")
    if len(args.server) != len(args.port):
        parser.error("Number of --server and --port arguments must match")
    if any(not value.strip() for value in args.server) or not command or not command[0]:
        parser.error("Nonempty server and verification commands are required")
    if any(not 1 <= port <= 65535 for port in args.port) or len(set(args.port)) != len(args.port):
        parser.error("Ports must be unique integers from 1 to 65535")
    if not math.isfinite(args.timeout) or args.timeout <= 0:
        parser.error("--timeout must be finite and positive")

    processes = []
    interruptions = Interruptions()
    previous = {sig: signal.signal(sig, interruptions) for sig in (signal.SIGINT, signal.SIGTERM)}
    try:
        for port in args.port:
            if listening(port):
                raise RuntimeError(f"Port {port} is already occupied; target the existing server directly")
        for server, port in zip(args.server, args.port):
            print(f"Starting server on port {port}: {server}", flush=True)
            process = interruptions.start(processes, server, shell=True)
            wait_ready(process, port, args.timeout)
        print(f"Servers listening; running: {command!r}", flush=True)
        verification = interruptions.start(processes, command)
        code = verification.wait()
        return code if code >= 0 else 128 - code
    except Interrupted as exc:
        print(f"Interrupted by signal {exc.signum}", file=sys.stderr)
        return 128 + exc.signum
    except (OSError, RuntimeError) as exc:
        print(f"with_server: {exc}", file=sys.stderr)
        return 1
    finally:
        for sig in previous:
            signal.signal(sig, signal.SIG_IGN)
        try:
            cleanup(processes)
        finally:
            for sig, handler in previous.items():
                signal.signal(sig, handler)


if __name__ == "__main__":
    sys.exit(main())
