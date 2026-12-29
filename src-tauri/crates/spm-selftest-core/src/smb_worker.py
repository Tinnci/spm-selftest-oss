import hashlib
import json
import os
import sys
import time
import zipfile

PROP_NAMES = (
    "build.prop",
    "META/build.prop",
    "SYSTEM/build.prop",
    "system/build.prop",
    "META/misc_info.txt",
    "META/metadata",
    "META-INF/com/android/metadata",
    "android-info.txt",
    "INIT_BOOT/RAMDISK/prop.default",
    "INIT_BOOT/RAMDISK/system/etc/ramdisk/build.prop",
    "BOOT/RAMDISK/prop.default",
    "ODM/etc/build.prop",
    "ODM/build.prop",
    "VENDOR/build.prop",
    "VENDOR/etc/build.prop",
    "PRODUCT/etc/build.prop",
    "PRODUCT/build.prop",
    "SYSTEM_EXT/etc/build.prop",
    "SYSTEM_EXT/build.prop",
)


def parse_props(text):
    props = {}
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        if k and k not in props:
            props[k] = v.strip()
    return props


def handle_stat(req):
    path = req["path"]
    t0 = time.monotonic()
    st = os.stat(path)
    is_dir = os.path.isdir(path)
    return {
        "ok": True,
        "is_dir": is_dir,
        "is_file": not is_dir,
        "size": 0 if is_dir else st.st_size,
        "mtime_ns": getattr(st, "st_mtime_ns", 0),
        "stat_ms": int((time.monotonic() - t0) * 1000),
    }


def scan_dir_level(root, base, depth, max_depth, out):
    with os.scandir(root) as it:
        for e in it:
            try:
                is_dir = e.is_dir(follow_symlinks=False)
                rel = os.path.relpath(e.path, base).replace("\\", "/")
                size = 0 if is_dir else e.stat(follow_symlinks=False).st_size
                out.append({"name": e.name, "rel": rel, "is_dir": is_dir, "size": size})
                if is_dir and depth < max_depth:
                    scan_dir_level(e.path, base, depth + 1, max_depth, out)
            except OSError:
                continue


def handle_ping(_req):
    return {"ok": True}


def handle_list_dir(req):
    path = req["path"]
    max_depth = int(req.get("max_depth", 0))
    entries = []
    t1 = time.monotonic()
    try:
        scan_dir_level(path, path, 0, max_depth, entries)
        is_dir = True
    except NotADirectoryError:
        is_dir = False
    scandir_ms = int((time.monotonic() - t1) * 1000)
    return {
        "ok": True,
        "is_dir": is_dir,
        "entries": entries,
        "stat_ms": 0,
        "scandir_ms": scandir_ms,
    }


def handle_read_magic(req):
    path = req["path"]
    count = max(1, min(int(req.get("bytes", 16)), 64))
    t0 = time.monotonic()
    with open(path, "rb") as f:
        head = f.read(count)
    tag = (
        "tsd"
        if head.startswith(b"%TSD-Header-")
        else (
            "zip"
            if head.startswith((b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08"))
            else ("vndrboot" if head.startswith(b"VNDRBOOT") else "unknown")
        )
    )
    return {
        "ok": True,
        "hex": head.hex(),
        "magic": tag,
        "size": len(head),
        "ms": int((time.monotonic() - t0) * 1000),
    }


def handle_read_small_file(req):
    path = req["path"]
    max_bytes = max(1, min(int(req.get("max_bytes", 524288)), 4 * 1024 * 1024))
    t0 = time.monotonic()
    with open(path, "rb") as f:
        raw = f.read(max_bytes)
    return {
        "ok": True,
        "text": raw.decode("utf-8", errors="replace"),
        "size": len(raw),
        "ms": int((time.monotonic() - t0) * 1000),
    }


def handle_zip_inspect(req):
    path = req["path"]
    read_props = bool(req.get("read_props", False))
    check_crc = bool(req.get("check_crc", False))
    t0 = time.monotonic()
    props = {}
    crc_ok = True
    bad_member = None
    with zipfile.ZipFile(path, "r") as zf:
        infos = zf.infolist()
        if read_props:
            for info in infos:
                name = info.filename
                lower = name.lower()
                if any(lower == p.lower() for p in PROP_NAMES) or lower.endswith("/build.prop"):
                    if info.file_size <= 512 * 1024:
                        with zf.open(info, "r") as fp:
                            text = fp.read(512 * 1024).decode("utf-8", errors="replace")
                        parsed = parse_props(text)
                        for k, v in parsed.items():
                            props.setdefault(k, v)
        if check_crc:
            bad_member = zf.testzip()
            crc_ok = bad_member is None
    return {
        "ok": True,
        "entry_count": len(infos),
        "props": props,
        "crc_ok": crc_ok,
        "bad_member": bad_member,
        "ms": int((time.monotonic() - t0) * 1000),
    }


def handle_sha256(req):
    path = req["path"]
    t0 = time.monotonic()
    h = hashlib.sha256()
    total = 0
    with open(path, "rb", buffering=0) as f:
        while True:
            chunk = f.read(4 * 1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
            total += len(chunk)
    return {
        "ok": True,
        "sha256": h.hexdigest(),
        "bytes": total,
        "ms": int((time.monotonic() - t0) * 1000),
    }


HANDLERS = {
    "ping": handle_ping,
    "stat": handle_stat,
    "list_dir": handle_list_dir,
    "read_magic": handle_read_magic,
    "read_small_file": handle_read_small_file,
    "zip_inspect": handle_zip_inspect,
    "sha256": handle_sha256,
}


def dispatch(raw):
    req_id = None
    t_start = time.monotonic()
    try:
        req = json.loads(raw)
        req_id = req.get("id")
        op = req.get("op")
        fn = HANDLERS.get(op)
        if fn is None:
            resp = {"id": req_id, "ok": False, "error": f"unknown op: {op}"}
        else:
            resp = fn(req)
            resp["id"] = req_id
    except OSError as e:
        resp = {
            "id": req_id,
            "ok": False,
            "winerror": getattr(e, "winerror", None),
            "error": str(e),
        }
    except (ValueError, KeyError, zipfile.BadZipFile) as e:
        resp = {"id": req_id, "ok": False, "error": str(e)}
    resp["py_internal_ms"] = int((time.monotonic() - t_start) * 1000)
    return json.dumps(resp, ensure_ascii=False)


def main():
    if len(sys.argv) >= 3 and sys.argv[1] == "--oneshot":
        sys.stdout.write(dispatch(sys.argv[2]) + "\n")
        sys.stdout.flush()
        return
    for line in sys.stdin:
        raw = line.strip()
        if not raw:
            continue
        sys.stdout.write(dispatch(raw) + "\n")
        sys.stdout.flush()


main()
