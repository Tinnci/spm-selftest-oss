# Changelog

All notable releases are documented here. Hidden HTML comment blocks (`<!-- whats-new:start -->` ... `<!-- whats-new:end -->`) stay invisible when rendered on GitHub and are parsed at build time by `scripts/generate-whats-new.mjs` into `src/generated/whats-new.json` for the in-app What's New carousel.

## v0.1.69 (2026-12-18)

<!-- whats-new:start -->
<!-- title_zh: 新功能速览 -->
<!-- subtitle: Recent highlights in preflight checks, MADA lock evaluation, and flash safety. -->
<!-- subtitle_zh: 交付物预检工作台、锁 MADA 范围管理与刷机安全加固的最新改进。 -->

<!-- slide:
id: preflight
badge: Preflight
badge_zh: 发布预检
title: Deliverable-checklist preflight workbench
title_zh: 交付物清单预检工作台
description: Prescan release folders or a single target_files.zip with instant deliverable status and live progress.
description_zh: 快速预扫发布目录或单个 target_files.zip，实时展示交付物就绪状态与校验进度。
visual: preflight
-->
- Lists required and platform-dependent files in matching preflight order and clears stale targets automatically.
- Reports corrupt archives live during validation and cancels in-flight prescans when preflight starts.
<!-- zh -->
- 按与正式预检一致的顺序展示候选文件，并在目标包消失时自动清理失效复用提示。
- 校验失败时实时报告损坏状态，启动正式预检时自动取消未完成的预扫任务。
<!-- /slide -->

<!-- slide:
id: mada
badge: Compliance
badge_zh: 合规评估
title: 3-state model MADA lock scope
title_zh: 三态机型锁 MADA 范围
description: Confirm MADA applicability inline in Checks or Record Info without losing unsaved edits.
description_zh: 在检查面板或记录信息中直接确认是否锁 MADA，切换时保留未保存的编辑草稿。
visual: mada
-->
- Persists by hardware key (model | device), propagates to unlocked siblings, and round-trips through backups.
- Keeps non-MADA patch badges, metadata fields, and XLSX exports free of lock dates, while qualifying unconfirmed records.
<!-- zh -->
- 优先按硬件键（model | device）持久化，自动同步同机型未冻结记录并随备份导入导出。
- 不锁 MADA 机型隐藏锁 MADA 日与相关徽章/导出列，未确认机型明确标注条件提示。
<!-- /slide -->

<!-- slide:
id: safety
badge: Reliability
badge_zh: 稳定性
title: Stronger baseline matching and flash safety
title_zh: 基线匹配与刷机安全加固
description: Tightened identity validation, encrypted-file detection, and index/cache durability across desktop and CLI.
description_zh: 加强机型身份校验、加密归档拦截及桌面端与 CLI 的索引和缓存可靠性。
visual: safety
-->
- Prioritizes complete hardware baseline matches and preserves valid baselines across hydrated index updates.
- Detects DLP/TSD-encrypted archives before flashing and guards cache locks and saved scope files from corruption.
<!-- zh -->
- 优先匹配完整硬件基线，并在重算检查时保留经过水合索引校验的有效基线。
- 刷机前检测 DLP/TSD 加密文件，并防止缓存锁冲突或损坏的配置覆盖已有数据。
<!-- /slide -->
<!-- whats-new:end -->

### Features

- Deliverable-checklist preflight workbench with directory prescan and live per-role validation progress.
- 3-state model MADA lock scope with inline confirmation, hardware-key persistence, sibling propagation, and backup round-tripping.

### Fixes

- Validated saved baselines against hydrated index summaries and prioritized complete hardware matches.
- Closed DLP/TSD encryption gaps during firmware download finalize and archive inspection.
- Preserved unsaved metadata drafts when updating MADA lock scope and cleared stale `target_files` reuse banners.
