import ctypes as c
from ctypes import wintypes as w
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile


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


def stat_only(source):
    generic_read, share_all, open_existing, normal_file = 0x80000000, 7, 3, 128
    handle = kernel.CreateFileW(source, generic_read, share_all, None, open_existing, normal_file, None)
    if handle == c.c_void_p(-1).value:
        raise_win32("open")
    try:
        size, high, low = source_state(handle)
        if size <= 0:
            raise StageError("stat", "The firmware file is empty.")
        emit("stat", bytes=size, mtime_high=high, mtime_low=low)
    finally:
        kernel.CloseHandle(handle)


def download(source, target):
    generic_read, share_all, open_existing, normal_file = 0x80000000, 7, 3, 128
    handle = kernel.CreateFileW(source, generic_read, share_all, None, open_existing, normal_file, None)
    if handle == c.c_void_p(-1).value:
        raise_win32("open")
    try:
        initial = source_state(handle)
        total = initial[0]
        if total <= 0:
            raise StageError("stat", "The firmware file is empty.")
        emit("progress", phase="downloading", bytes=0, total=total)
        buffer = c.create_string_buffer(8 * 1024 * 1024)
        view = memoryview(buffer).cast("B")
        received = w.DWORD()
        digest = hashlib.sha256()
        written = 0
        step = 32 * 1024 * 1024
        try:
            staging_ctx = tempfile.TemporaryDirectory(prefix=".spm-download-", dir=target.parent)
        except OSError as error:
            raise StageError("write", str(error), getattr(error, "winerror", None)) from error
        with staging_ctx as staging:
            part = Path(staging) / "firmware.partial"
            try:
                output = part.open("xb")
            except OSError as error:
                raise StageError("write", str(error), getattr(error, "winerror", None)) from error
            with output:
                while True:
                    checked(kernel.ReadFile(handle, buffer, len(buffer), c.byref(received), None), "read")
                    if received.value == 0:
                        break
                    chunk = view[:received.value]
                    before = written
                    written += len(chunk)
                    if written > total:
                        raise StageError("read", "The source grew during the download.")
                    try:
                        wrote = output.write(chunk)
                    except OSError as error:
                        raise StageError("write", str(error), getattr(error, "winerror", None)) from error
                    if wrote != len(chunk):
                        raise StageError("write", "Incomplete write to the local firmware file.")
                    digest.update(chunk)
                    if written // step != before // step or written == total:
                        emit("progress", phase="downloading", bytes=written, total=total)
                try:
                    output.flush()
                    os.fsync(output.fileno())
                except OSError as error:
                    raise StageError("write", str(error), getattr(error, "winerror", None)) from error
            if written != total or source_state(handle) != initial:
                raise StageError("read", "The source changed or ended early during the download.")
            expected = digest.hexdigest()
            emit("progress", phase="verifying", bytes=written, total=total)
            try:
                with part.open("rb") as saved:
                    disk_digest = hashlib.file_digest(saved, "sha256").hexdigest()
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
            path=str(target),
            bytes=written,
            sha256=expected,
            mtime_high=initial[1],
            mtime_low=initial[2],
        )
    finally:
        kernel.CloseHandle(handle)


try:
    if len(sys.argv) >= 3 and sys.argv[1] == "--stat-only":
        stat_only(sys.argv[2])
    else:
        download(sys.argv[1], Path(sys.argv[2]))
except StageError as error:
    emit_error(error.stage, error.message, error.win32_code)
    sys.exit(1)
except (OSError, ValueError) as error:
    emit_error("unknown", str(error), getattr(error, "winerror", None))
    sys.exit(1)
