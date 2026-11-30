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


def checked(ok):
    if not ok:
        raise c.WinError(c.get_last_error())


def source_state(handle):
    size = c.c_longlong()
    modified = w.FILETIME()
    checked(kernel.GetFileSizeEx(handle, c.byref(size)))
    checked(kernel.GetFileTime(handle, None, None, c.byref(modified)))
    return size.value, modified.dwHighDateTime, modified.dwLowDateTime


def stat_only(source):
    generic_read, share_all, open_existing, normal_file = 0x80000000, 7, 3, 128
    handle = kernel.CreateFileW(source, generic_read, share_all, None, open_existing, normal_file, None)
    if handle == c.c_void_p(-1).value:
        raise c.WinError(c.get_last_error())
    try:
        size, high, low = source_state(handle)
        if size <= 0:
            raise ValueError("The firmware file is empty.")
        emit("stat", bytes=size, mtime_high=high, mtime_low=low)
    finally:
        kernel.CloseHandle(handle)


def download(source, target):
    generic_read, share_all, open_existing, normal_file = 0x80000000, 7, 3, 128
    handle = kernel.CreateFileW(source, generic_read, share_all, None, open_existing, normal_file, None)
    if handle == c.c_void_p(-1).value:
        raise c.WinError(c.get_last_error())
    try:
        initial = source_state(handle)
        total = initial[0]
        if total <= 0:
            raise ValueError("The firmware file is empty.")
        emit("progress", bytes=0, total=total)
        buffer = c.create_string_buffer(8 * 1024 * 1024)
        view = memoryview(buffer).cast("B")
        received = w.DWORD()
        digest = hashlib.sha256()
        written = 0
        step = 32 * 1024 * 1024
        with tempfile.TemporaryDirectory(prefix=".spm-download-", dir=target.parent) as staging:
            part = Path(staging) / "firmware.partial"
            with part.open("xb") as output:
                while True:
                    checked(kernel.ReadFile(handle, buffer, len(buffer), c.byref(received), None))
                    if received.value == 0:
                        break
                    chunk = view[:received.value]
                    before = written
                    written += len(chunk)
                    if written > total:
                        raise ValueError("The source grew during the download.")
                    if output.write(chunk) != len(chunk):
                        raise OSError("Incomplete write to the local firmware file.")
                    digest.update(chunk)
                    if written // step != before // step or written == total:
                        emit("progress", bytes=written, total=total)
                output.flush()
                os.fsync(output.fileno())
            if written != total or source_state(handle) != initial:
                raise ValueError("The source changed or ended early during the download.")
            expected = digest.hexdigest()
            with part.open("rb") as saved:
                disk_digest = hashlib.file_digest(saved, "sha256").hexdigest()
            if part.stat().st_size != total or disk_digest != expected:
                raise ValueError("The saved file differs from the SMB data stream.")
            os.rename(part, target)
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
except (OSError, ValueError) as error:
    emit("error", message=str(error))
    sys.exit(1)
