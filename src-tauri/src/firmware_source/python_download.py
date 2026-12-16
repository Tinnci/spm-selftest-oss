import ctypes as c
from ctypes import wintypes as w
import hashlib
import json
import os
from pathlib import Path
import queue
import shutil
import sys
import tempfile
import threading
import time


def emit(kind, **fields):
    print(json.dumps({"kind": kind, **fields}), flush=True)


kernel = c.WinDLL("kernel32", use_last_error=True)
kernel.CreateFileW.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, c.c_void_p, w.DWORD, w.DWORD, w.HANDLE]
kernel.CreateFileW.restype = w.HANDLE
kernel.ReadFile.argtypes = [w.HANDLE, c.c_void_p, w.DWORD, c.POINTER(w.DWORD), c.c_void_p]
kernel.ReadFile.restype = w.BOOL
kernel.GetFileSizeEx.argtypes = [w.HANDLE, c.POINTER(c.c_longlong)]
kernel.GetFileSizeEx.restype = w.BOOL
kernel.GetFileTime.argtypes = [w.HANDLE, c.c_void_p, c.c_void_p, c.POINTER(w.FILETIME)]
kernel.GetFileTime.restype = w.BOOL
kernel.CloseHandle.argtypes = [w.HANDLE]
kernel.CloseHandle.restype = w.BOOL
kernel.GetCurrentProcess.argtypes = []
kernel.GetCurrentProcess.restype = w.HANDLE
kernel.SetPriorityClass.argtypes = [w.HANDLE, w.DWORD]
kernel.SetPriorityClass.restype = w.BOOL


class StageError(Exception):
    def __init__(self, stage, message, win32_code=None):
        super().__init__(message)
        self.stage = stage
        self.message = message
        self.win32_code = win32_code


def emit_error(stage, message, win32_code=None):
    fields = {"stage": stage, "message": message}
    if win32_code is not None:
        fields["win32Code"] = win32_code
    emit("error", **fields)


def raise_win32(stage):
    code = c.get_last_error()
    raise StageError(stage, str(c.WinError(code)), code or None)


def checked(ok, stage):
    if not ok:
        raise_win32(stage)


def source_state(handle):
    size = c.c_longlong()
    modified = w.FILETIME()
    checked(kernel.GetFileSizeEx(handle, c.byref(size)), "stat")
    checked(kernel.GetFileTime(handle, None, None, c.byref(modified)), "stat")
    return size.value, modified.dwHighDateTime, modified.dwLowDateTime


def extended_path(path):
    text = os.fspath(path)
    if len(text.encode("utf-16-le")) < 480 or text.startswith("\\\\?\\"):
        return text
    text = os.path.normpath(text)
    if text.startswith("\\\\"):
        return "\\\\?\\UNC\\" + text[2:]
    if os.path.isabs(text):
        return "\\\\?\\" + text
    return text


def stat_only(source):
    generic_read, share_all, open_existing, normal_file = 0x80000000, 7, 3, 128
    handle = kernel.CreateFileW(extended_path(source), generic_read, share_all, None, open_existing, normal_file, None)
    if handle == c.c_void_p(-1).value:
        raise_win32("open")
    try:
        size, high, low = source_state(handle)
        if size <= 0:
            raise StageError("stat", "The firmware file is empty.")
        emit("stat", bytes=size, mtime_high=high, mtime_low=low)
    finally:
        kernel.CloseHandle(handle)


def progress_stats(done, total, started, last_t, last_done, ema_rate):
    now = time.monotonic()
    dt = now - last_t
    delta = done - last_done
    if dt > 0.05 and delta > 0:
        inst = delta / dt
        ema_rate = inst if ema_rate is None else (0.35 * inst + 0.65 * ema_rate)
    elif ema_rate is None:
        elapsed = now - started
        if elapsed > 0.05 and done > 0:
            ema_rate = done / elapsed
    rate = int(ema_rate) if ema_rate and ema_rate > 0 else None
    eta = None
    if rate and total > done:
        eta = int(round((total - done) / rate))
    elif total == done:
        eta = 0
    return now, done, ema_rate, rate, eta


def emit_progress(phase, done, total, rate, eta):
    fields = {"phase": phase, "bytes": done, "total": total}
    if rate is not None:
        fields["bytesPerSec"] = rate
    if eta is not None:
        fields["etaSeconds"] = eta
    emit("progress", **fields)


class FixedStagingDir:
    def __init__(self, path):
        self.path = Path(path)

    def __enter__(self):
        os.makedirs(self.path, exist_ok=True)
        return str(self.path)

    def __exit__(self, exc_type, exc, tb):
        shutil.rmtree(self.path, ignore_errors=True)
        return False


def download(source, target, low_io=False, staging_dir=None):
    original_target = target
    target = Path(extended_path(target))
    if staging_dir:
        staging_dir = extended_path(staging_dir)
    if low_io:
        try:
            kernel.SetPriorityClass(kernel.GetCurrentProcess(), 0x00100000)
        except OSError:
            pass
    generic_read, share_all, open_existing, sequential_scan = 0x80000000, 7, 3, 0x08000080
    handle = kernel.CreateFileW(extended_path(source), generic_read, share_all, None, open_existing, sequential_scan, None)
    if handle == c.c_void_p(-1).value:
        raise_win32("open")
    try:
        initial = source_state(handle)
        total = initial[0]
        if total <= 0:
            raise StageError("stat", "The firmware file is empty.")
        try:
            usage = shutil.disk_usage(target.parent)
        except OSError as error:
            raise StageError("allocate", str(error), getattr(error, "winerror", None)) from error
        if usage.free < total:
            raise StageError(
                "allocate",
                f"Not enough free disk space in {target.parent} (need {total} bytes, available {usage.free} bytes).",
                112,
            )
        emit("progress", phase="allocating", bytes=0, total=total)
        try:
            if staging_dir:
                staging_ctx = FixedStagingDir(staging_dir)
            else:
                staging_ctx = tempfile.TemporaryDirectory(prefix=".spm-download-", dir=target.parent)
        except OSError as error:
            raise StageError("allocate", str(error), getattr(error, "winerror", None)) from error
        with staging_ctx as staging:
            part = Path(staging) / "firmware.partial"
            try:
                output = part.open("xb", buffering=0)
            except OSError as error:
                raise StageError("allocate", str(error), getattr(error, "winerror", None)) from error
            alloc_step = min(256 * 1024 * 1024, max(32 * 1024 * 1024, total // 16))
            alloc_started = time.monotonic()
            alloc_last_t = alloc_started
            alloc_last_done = 0
            alloc_ema = None
            allocated = 0
            try:
                while allocated < total:
                    next_size = min(total, allocated + alloc_step)
                    output.truncate(next_size)
                    allocated = next_size
                    alloc_last_t, alloc_last_done, alloc_ema, alloc_rate, alloc_eta = progress_stats(
                        allocated, total, alloc_started, alloc_last_t, alloc_last_done, alloc_ema
                    )
                    emit_progress("allocating", allocated, total, alloc_rate, alloc_eta)
                output.seek(0)
            except OSError as error:
                output.close()
                raise StageError("allocate", str(error), getattr(error, "winerror", None)) from error
            emit("progress", phase="downloading", bytes=0, total=total)
            digest = hashlib.sha256()
            written = 0
            step = 16 * 1024 * 1024
            started = time.monotonic()
            last_t = started
            last_done = 0
            ema_rate = None
            pool_slots = 2 if low_io else 4
            buf_size = (2 * 1024 * 1024) if low_io else (8 * 1024 * 1024)
            flush_step = 128 * 1024 * 1024
            last_flushed = 0
            free_bufs = queue.Queue(maxsize=pool_slots)
            filled_bufs = queue.Queue(maxsize=pool_slots)
            for _ in range(pool_slots):
                b = c.create_string_buffer(buf_size)
                free_bufs.put((b, memoryview(b).cast("B")))
            stop_event = threading.Event()
            reader_error = [None]

            def reader_worker():
                received = w.DWORD()
                try:
                    while not stop_event.is_set():
                        slot = None
                        while not stop_event.is_set():
                            try:
                                slot = free_bufs.get(timeout=0.1)
                                break
                            except queue.Empty:
                                continue
                        if slot is None:
                            break
                        buf, view = slot
                        checked(kernel.ReadFile(handle, buf, buf_size, c.byref(received), None), "read")
                        if received.value == 0:
                            free_bufs.put(slot)
                            break
                        payload = (buf, view, received.value)
                        while not stop_event.is_set():
                            try:
                                filled_bufs.put(payload, timeout=0.1)
                                break
                            except queue.Full:
                                continue
                except StageError as error:
                    reader_error[0] = error
                except (OSError, ValueError) as error:
                    reader_error[0] = StageError("read", str(error), getattr(error, "winerror", None))
                finally:
                    while True:
                        try:
                            filled_bufs.put(None, timeout=0.1)
                            break
                        except queue.Full:
                            if stop_event.is_set():
                                break

            reader = threading.Thread(target=reader_worker, daemon=True)
            reader.start()
            try:
                with output:
                    while True:
                        item = filled_bufs.get()
                        if item is None:
                            break
                        buf, view, n = item
                        try:
                            before = written
                            written += n
                            if written > total:
                                raise StageError("read", "The source grew during the download.")
                            offset = 0
                            chunk_view = view[:n]
                            while offset < n:
                                try:
                                    wrote = output.write(chunk_view[offset:])
                                except OSError as error:
                                    raise StageError("write", str(error), getattr(error, "winerror", None)) from error
                                if wrote is None or wrote <= 0:
                                    raise StageError("write", "Incomplete write to the local firmware file.")
                                offset += wrote
                            digest.update(chunk_view)
                            if low_io and (written - last_flushed) >= flush_step:
                                try:
                                    output.flush()
                                    os.fsync(output.fileno())
                                except OSError as error:
                                    raise StageError("write", str(error), getattr(error, "winerror", None)) from error
                                last_flushed = written
                            now = time.monotonic()
                            if written // step != before // step or (now - last_t) >= 0.5 or written == total:
                                last_t, last_done, ema_rate, rate, eta = progress_stats(
                                    written, total, started, last_t, last_done, ema_rate
                                )
                                emit_progress("downloading", written, total, rate, eta)
                        finally:
                            free_bufs.put((buf, view))
                    try:
                        output.flush()
                        os.fsync(output.fileno())
                    except OSError as error:
                        raise StageError("write", str(error), getattr(error, "winerror", None)) from error
            except BaseException:
                stop_event.set()
                reader.join(timeout=2.0)
                raise
            reader.join()
            del free_bufs
            del filled_bufs
            if reader_error[0] is not None:
                raise reader_error[0]
            if written != total or source_state(handle) != initial:
                raise StageError("read", "The source changed or ended early during the download.")
            expected = digest.hexdigest()
            v_started = time.monotonic()
            v_last_t = v_started
            v_last_done = 0
            v_ema = None
            v_done = 0
            v_step = 32 * 1024 * 1024
            emit("progress", phase="verifying", bytes=0, total=total)
            try:
                disk_hash = hashlib.sha256()
                vbuf = bytearray(buf_size)
                vview = memoryview(vbuf)
                with part.open("rb", buffering=0) as saved:
                    while True:
                        n = saved.readinto(vview)
                        if not n:
                            break
                        disk_hash.update(vview[:n])
                        v_before = v_done
                        v_done += n
                        now = time.monotonic()
                        if v_done // v_step != v_before // v_step or (now - v_last_t) >= 0.5 or v_done == total:
                            v_last_t, v_last_done, v_ema, v_rate, v_eta = progress_stats(
                                v_done, total, v_started, v_last_t, v_last_done, v_ema
                            )
                            emit_progress("verifying", v_done, total, v_rate, v_eta)
                disk_digest = disk_hash.hexdigest()
                saved_size = part.stat().st_size
            except OSError as error:
                raise StageError("verify", str(error), getattr(error, "winerror", None)) from error
            if saved_size != total or disk_digest != expected:
                raise StageError("verify", "The saved file differs from the SMB data stream.")
            try:
                os.rename(part, target)
            except OSError as error:
                raise StageError("rename", str(error), getattr(error, "winerror", None)) from error
        emit(
            "result",
            path=str(original_target),
            bytes=written,
            sha256=expected,
            mtime_high=initial[1],
            mtime_low=initial[2],
        )
    finally:
        kernel.CloseHandle(handle)


def main(argv):
    if len(argv) >= 3 and argv[1] == "--stat-only":
        stat_only(argv[2])
        return
    low_io = False
    staging_dir = None
    positional = []
    idx = 1
    while idx < len(argv):
        arg = argv[idx]
        if arg == "--low-io":
            low_io = True
            idx += 1
        elif arg == "--staging-dir" and idx + 1 < len(argv):
            staging_dir = argv[idx + 1]
            idx += 2
        else:
            positional.append(arg)
            idx += 1
    download(positional[0], Path(positional[1]), low_io=low_io, staging_dir=staging_dir)


try:
    main(sys.argv)
except StageError as error:
    emit_error(error.stage, error.message, error.win32_code)
    sys.exit(1)
except (OSError, ValueError) as error:
    emit_error("unknown", str(error), getattr(error, "winerror", None))
    sys.exit(1)
