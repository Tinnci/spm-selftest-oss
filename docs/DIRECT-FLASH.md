# Direct Version-Path Flashing

**Direct Flash** lets engineers supply a single firmware path (local, UNC, SMB, or archive) and flash one or more connected devices end-to-end without manually picking vendor tools or hunting for COM ports.

## Supported Inputs & Link Formats

| Input Type | Examples | Behavior |
| --- | --- | --- |
| **Local file / folder** | `D:\Firmware\V1.2.pac`, `/mnt/fw/V1.2/` | Inspected directly |
| **Windows Explorer quoted path** | `"D:\Firmware\V1.2\build.pac"` | Quotes stripped automatically |
| **`file://` URL** | `file:///D:/Firmware/V1.2%20Build/build.pac` | Decoded to local/UNC path |
| **UNC / `smb://` share** | `\\nas\Publish\ModelX\V1.2`, `smb://nas/Publish/ModelX` | Staged locally with integrity verification before flashing |
| **Forward-slash UNC / Chat snippet** | `//nas/Publish/V1.2/build.pac`, `Build: "\\nas\Publish\a.pac"` | Path extracted automatically |
| **ZIP archive** | `ModelX_V1.2.zip` | Central directory inspected first; safely extracted on flash (zip-slip & zip-bomb guarded) |
| **Drag & drop / Clipboard** | Drop from Windows Explorer or click **Paste link** | Opens Direct Flash and inspects immediately |

If Windows cannot inspect a file directly on a configured firmware share, choose **Download and inspect locally**. Select a local folder, then Direct Flash verifies the saved copy and inspects its local path. Flashing still requires a separate confirmation.

## Firmware paths and cache

Select a shortened path to expand it. Copy uses the complete value, including the server and share. The original source and local file have separate controls. **Edit path** opens the local input. A ZIP member is shown relative to the archive root.

On Windows, Direct Flash checks the actual paths after extraction. It tries a short name or temporary directory link before copying a package. Keep XML and Scatter files with their companion files. If a single manifest cannot be shortened safely, select the package directory or move it to a shallower local folder.

In **Settings**, open the firmware cache and select the short-path migration action. Pick a short local parent such as `D:\`. The app creates a fresh `SPM` subfolder and verifies the copy before switching. The old directory stays on disk. If a cached file disappears, review the restored source and version before flashing again.

## Tool discovery

At startup the desktop app checks known tool locations. A single directory outside PATH can be added from the notification after confirming the directory. For multiple directories, open tool settings and review each location. The panel keeps these actions available after the notification closes. If Android tools are missing, choose the official or accelerated download and select the extracted Platform-Tools directory.

## Supported Engines

| Engine | Detected Files | Tool Location | Key Guardrails |
| --- | --- | --- | --- |
| **UNISOC** | `.pac` | `Desktop\UNISOC download tools\Bin\CmdDloader.exe` | Full header + data CRC16 verification, `WriteEfuse=0`, requires `Download Result = Passed;` |
| **MTK V5** | `*_scatter.txt` | `Desktop\SP_Flash_Tool_Selector_*\SP_Flash_Tool_V5\flash_tool.exe` | Auto-discovers DA `.bin` and `.auth`, validates all enabled scatter images, defaults to `firmware-upgrade` with `download-only` fallback |
| **MTK V6** | `flash.xml` / `cflashtool-config` `.xml` | `Desktop\SP_Flash_Tool_Selector_*\SP_Flash_Tool_V6\SPFlashToolV6.exe` | Defaults to `-c firmware-upgrade -f flash.xml` for full packages; falls back to `WRITE-PARTITIONS` + optional `REBOOT` console XML for partial partitions or console XML |
| **Fastboot** | `.img` or multi-partition `.img` folder | Bundled `tools/fastboot`, `PATH`, `ANDROID_SDK_ROOT`, `ANDROID_HOME` | Requires unlocked bootloader, validates non-empty images, auto-switches to `fastbootd` for dynamic partitions |

## Multi-Device Discovery & Recommendation

When **Direct Flash** inspects a firmware path, `flash_discover_targets` probes all connected **ADB**, **Fastboot**, and **Windows COM** targets and ranks them:

- **Recommended**: SoC vendor / chip / product matches the firmware package, or the device is already in the required download COM/Fastboot mode.
- **Compatible**: Valid transport that can switch into download mode.
- **Check (`warning`)**: `unauthorized` ADB device (prompts to accept USB debugging) or unknown SoC.
- **Incompatible**: SoC mismatch (e.g., MediaTek phone for a UNISOC `.pac`), `offline` ADB, or locked bootloader.

> [!IMPORTANT]
> When **2 or more compatible machines** are connected simultaneously, Direct Flash locks the **Flash version** button until you explicitly select the exact target card (or pass `--serial` / `--fastboot-serial` / `--port` in CLI).

## Automatic Download-Mode Transitions

| Target Platform | Current State | Automatic Action | Manual Fallback |
| --- | --- | --- | --- |
| **UNISOC** | Android (ADB) | `adb -s <serial> reboot autodloader` → polls `SPRD U2S Diag` COM | Power off, hold download key, plug USB |
| **MediaTek** | Android (ADB) | `adb -s <serial> reboot` (PreLoader VCOM) or `adb -s <serial> reboot download` | Power off & reconnect USB (hold Vol-/Vol+ if required) |
| **Fastboot (bootloader)** | Bootloader | Ready immediately for `boot` / `dtbo` / `recovery`; runs `fastboot reboot fastboot` for dynamic partitions | — |
| **Fastboot (ADB)** | Android (ADB) | `adb reboot bootloader` or `adb reboot fastboot` | Hardware key combo to Bootloader/Fastbootd |

You can also trigger download mode manually from any UNISOC or MediaTek ADB card using **Enter download mode**, or from **Settings → Firmware flashing → Reboot device**.

## Batch Queue, History & Capture Chaining

- **Sequential Batch Queue**: Toggle **Batch queue** when 2+ targets are present to stage/extract the firmware **once** and flash each selected target in sequence with per-device status badges and optional **Continue queue if one device fails**.
- **Flash History**: Every GUI and CLI direct flash run is recorded to `flash-history.json` (capped at 100 entries) with 1-click **Use path** and **Reveal** log actions.
- **Post-Flash Capture Chaining**: Enable **Wait for ADB device after reboot** (and optionally **Open Self-Test capture after boot**) to jump straight from flashing into `CollectionDialog` with the device serial and flashed build note pre-filled.
