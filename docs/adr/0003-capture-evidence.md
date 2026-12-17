# ADR 0003: Device capture evidence and timing

- Status: implemented
- Date: 2026-12-17

## Context

A device may expose several DRM plugins. Vendor properties may describe
supported levels even when the current session uses a different level.
Older records store the Widevine level without a source and can have two
SELinux readings.

## Decision

Use the first recognized Widevine security level from the Widevine section
of `media.drm`, the Widevine AIDL service, then Widevine metrics. Read metrics
when the level, version or HDCP data is incomplete. Preserve the winning
source in `fields.widevine_source`. Keep a property fallback in
`fields.widevine_inferred_level` and leave `fields.widevine_level` unset
(`(not set)`) in that case. Only the latter field participates in the L1
to L3 downgrade check. Existing records retain their original levels because
their provenance cannot always be reconstructed.

Use one hardware probe for the SELinux runtime mode. On recheck, prefer
`cdd.security.selinux` and fall back to the original `fields.selinux`.
Opening a saved report preserves its stored checks. Rechecking applies the
current rules.

## Operational impact

Each capture schedules at most three concurrent ADB commands. Launcher
inspection and CDD queries overlap. Hardware inspection runs separately
because its MMI automation can change the foreground activity.

The optional `hardware.capture_ms` map contains elapsed milliseconds for
`properties`, `packages`, `drm`, `launcher`, `cdd`, `hardware` and `total`.
Compare `total` across captures on the same device. It measures collection
through hardware inspection and excludes review and persistence. Overlapping
stages make their sum larger than wall time. Timing data stays out of build
diffs.
