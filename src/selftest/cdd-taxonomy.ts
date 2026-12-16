export type CddDomainId =
  | "api_vintf"
  | "display_hw"
  | "identity_channel"
  | "security"
  | "gms_mainline"
  | "partitions";

export type CddPropRow = {
  key: string;
  left: string;
  right: string;
};

export type CddSummaryCard = {
  id: string;
  labelKey: string;
  value: string;
  alert?: boolean;
};

export type CddPartitionCheck = {
  comparedKeys: Set<string>;
  mismatchKeys: Set<string>;
  expectedByKey: Record<string, string>;
};

export const FROZEN_CDD_PROPS = new Set([
  "ro.board.api_level",
  "ro.board.first_api_level",
  "ro.vendor.api_level",
  "ro.product.first_api_level",
  "ro.build.version.sdk",
  "ro.build.version.release",
  "ro.vndk.version",
  "ro.sf.lcd_density",
  "ro.product.brand",
  "ro.product.model",
  "ro.product.device",
  "ro.product.name",
  "ro.product.manufacturer",
  "ro.product.cpu.abi",
  "ro.product.cpu.abilist",
  "ro.product.cpu.abilist64",
  "ro.opengles.version",
  "ro.treble.enabled",
  "ro.boot.dynamic_partitions",
  "ro.build.ab_update",
  "ro.config.low_ram",
  "ro.build.characteristics",
  "ro.build.version.media_performance_class",
  "ro.build.version.preview_sdk",
  "ro.com.google.clientidbase",
  "cdd.display.size",
  "cdd.display.density",
  "cdd.vintf.target_fcm_level",
  "cdd.kernel.release",
]);

export const CDD_DOMAIN_ORDER: CddDomainId[] = [
  "api_vintf",
  "display_hw",
  "identity_channel",
  "security",
  "gms_mainline",
  "partitions",
];

const PARTITION_PREFIXES = [
  "ro.product.system.",
  "ro.product.vendor.",
  "ro.product.odm.",
  "ro.product.product.",
  "ro.product.system_ext.",
];

const PARTITION_FINGERPRINTS = new Set([
  "ro.system.build.fingerprint",
  "ro.vendor.build.fingerprint",
  "ro.product.build.fingerprint",
  "ro.odm.build.fingerprint",
  "ro.system_ext.build.fingerprint",
  "ro.bootimage.build.fingerprint",
]);

const PROP_LABEL_KEYS: Record<string, string> = {
  "ro.board.api_level": "selftest.cddLabel.boardApi",
  "ro.board.first_api_level": "selftest.cddLabel.boardFirstApi",
  "ro.vendor.api_level": "selftest.cddLabel.vendorApi",
  "ro.product.first_api_level": "selftest.cddLabel.firstApi",
  "ro.build.version.sdk": "selftest.cddLabel.sdk",
  "ro.build.version.release": "selftest.cddLabel.release",
  "ro.build.version.preview_sdk": "selftest.cddLabel.previewSdk",
  "ro.build.version.media_performance_class": "selftest.cddLabel.mpc",
  "ro.vndk.version": "selftest.cddLabel.vndk",
  "cdd.vintf.target_fcm_level": "selftest.cddLabel.fcm",
  "cdd.kernel.release": "selftest.cddLabel.kernel",
  "ro.sf.lcd_density": "selftest.cddLabel.lcdDensity",
  "cdd.display.size": "selftest.cddLabel.displaySize",
  "cdd.display.density": "selftest.cddLabel.displayDensity",
  "cdd.memory.total_mb": "selftest.cddLabel.memory",
  "cdd.graphics.gles_version": "selftest.cddLabel.gles",
  "ro.config.low_ram": "selftest.cddLabel.lowRam",
  "ro.build.characteristics": "selftest.cddLabel.characteristics",
  "ro.com.google.clientidbase": "selftest.cddLabel.clientId",
  "ro.com.google.gmsversion": "selftest.cddLabel.gmsVersion",
  "ro.build.version.base_os": "selftest.cddLabel.baseOs",
  "ro.vendor.build.version.base_os": "selftest.cddLabel.vendorBaseOs",
  "ro.crypto.state": "selftest.cddLabel.cryptoState",
  "cdd.security.selinux": "selftest.cddLabel.selinux",
  "cdd.drm.widevine.level": "selftest.cddLabel.widevineLevel",
  "cdd.apex.count": "selftest.cddLabel.apexCount",
  "cdd.pkg.com.google.android.gms": "selftest.cddLabel.gmsCoreVer",
  "cdd.pkg.com.android.vending": "selftest.cddLabel.playStoreVer",
  "cdd.pkg.com.google.android.webview": "selftest.cddLabel.webviewVer",
};

export function isFrozenCddProp(key: string): boolean {
  return (
    FROZEN_CDD_PROPS.has(key) ||
    key.startsWith("ro.board.") ||
    key.startsWith("ro.vendor.api") ||
    key.startsWith("ro.product.first_api") ||
    key.startsWith("ro.com.google.clientidbase")
  );
}

export function isPartitionMirrorProp(key: string): boolean {
  return (
    PARTITION_FINGERPRINTS.has(key) ||
    PARTITION_PREFIXES.some((prefix) => key.startsWith(prefix))
  );
}

export function classifyCddDomain(key: string): CddDomainId {
  if (isPartitionMirrorProp(key)) {
    return "partitions";
  }
  if (
    key === "ro.vendor.build.version.base_os" ||
    key.startsWith("cdd.security.") ||
    key.startsWith("cdd.drm.") ||
    key.includes("security_patch")
  ) {
    return "security";
  }
  if (
    key.startsWith("ro.board.") ||
    key.startsWith("ro.vendor.api") ||
    key.startsWith("ro.product.first_api") ||
    key.startsWith("ro.vendor.build.version.") ||
    key.startsWith("ro.odm.build.version.") ||
    key.startsWith("cdd.vintf.") ||
    key.startsWith("cdd.kernel.") ||
    key === "ro.build.version.sdk" ||
    key === "ro.build.version.release" ||
    key === "ro.build.version.codename" ||
    key === "ro.build.version.preview_sdk" ||
    key === "ro.build.version.media_performance_class" ||
    key === "ro.vndk.version" ||
    key === "ro.product.vndk.version" ||
    key === "ro.treble.enabled" ||
    key === "ro.boot.dynamic_partitions" ||
    key === "ro.build.ab_update"
  ) {
    return "api_vintf";
  }
  if (
    key === "ro.sf.lcd_density" ||
    key === "ro.opengles.version" ||
    key.startsWith("ro.product.cpu.") ||
    key.startsWith("ro.soc.") ||
    key.startsWith("cdd.display.") ||
    key.startsWith("cdd.memory.") ||
    key.startsWith("cdd.graphics.")
  ) {
    return "display_hw";
  }
  if (
    key.startsWith("ro.com.google.gmsversion") ||
    key.startsWith("cdd.apex.") ||
    key.startsWith("cdd.pkg.")
  ) {
    return "gms_mainline";
  }
  if (
    key.startsWith("ro.crypto.") ||
    key.startsWith("ro.boot.") ||
    key.startsWith("ro.hardware.") ||
    key === "ro.build.version.base_os" ||
    key === "ro.build.type" ||
    key === "ro.build.tags" ||
    key === "ro.debuggable" ||
    key === "ro.adb.secure"
  ) {
    return "security";
  }
  return "identity_channel";
}

export function cddPropLabelKey(key: string): string | undefined {
  if (PROP_LABEL_KEYS[key]) return PROP_LABEL_KEYS[key];
  if (key.startsWith("ro.com.google.clientidbase.")) {
    return "selftest.cddLabel.clientId";
  }
  return undefined;
}

export function analyzePartitionConsistency(
  props: Record<string, string>,
): CddPartitionCheck {
  const comparedKeys = new Set<string>();
  const mismatchKeys = new Set<string>();
  const expectedByKey: Record<string, string> = {};
  for (const field of ["brand", "model", "device", "name", "manufacturer"]) {
    const primary = props[`ro.product.${field}`]?.trim();
    if (!primary) continue;
    for (const prefix of PARTITION_PREFIXES) {
      const fullKey = `${prefix}${field}`;
      const val = props[fullKey]?.trim();
      if (!val) continue;
      comparedKeys.add(fullKey);
      if (val !== primary) {
        mismatchKeys.add(fullKey);
        expectedByKey[fullKey] = primary;
      }
    }
  }
  return { comparedKeys, mismatchKeys, expectedByKey };
}

export function buildCddSummaryStrip(
  props: Record<string, string>,
  alertKeys?: Set<string>,
): CddSummaryCard[] {
  const cards: CddSummaryCard[] = [];
  const sdk = props["ro.build.version.sdk"];
  const firstApi = props["ro.product.first_api_level"];
  const boardApi = props["ro.board.api_level"];
  const apiParts = [
    sdk ? `SDK ${sdk}` : "",
    firstApi ? `First ${firstApi}` : "",
    boardApi ? `Board ${boardApi}` : "",
  ].filter(Boolean);
  if (apiParts.length) {
    cards.push({
      id: "api",
      labelKey: "selftest.cddSummary.api",
      value: apiParts.join(" · "),
      alert:
        alertKeys?.has("ro.board.api_level") ||
        alertKeys?.has("ro.product.first_api_level") ||
        alertKeys?.has("ro.build.version.sdk"),
    });
  }

  const size = props["cdd.display.size"];
  const density = props["cdd.display.density"] || props["ro.sf.lcd_density"];
  const displayParts = [size || "", density ? `${density} dpi` : ""].filter(
    Boolean,
  );
  if (displayParts.length) {
    cards.push({
      id: "display",
      labelKey: "selftest.cddSummary.display",
      value: displayParts.join(" · "),
      alert:
        alertKeys?.has("ro.sf.lcd_density") ||
        alertKeys?.has("cdd.display.density") ||
        alertKeys?.has("cdd.display.size"),
    });
  }

  const fcm = props["cdd.vintf.target_fcm_level"];
  const kernel = props["cdd.kernel.release"]?.split("-")[0];
  const vintfParts = [fcm ? `FCM ${fcm}` : "", kernel || ""].filter(Boolean);
  if (vintfParts.length) {
    cards.push({
      id: "vintf",
      labelKey: "selftest.cddSummary.vintf",
      value: vintfParts.join(" · "),
      alert:
        alertKeys?.has("cdd.vintf.target_fcm_level") ||
        alertKeys?.has("cdd.kernel.release"),
    });
  }

  const memMb = props["cdd.memory.total_mb"];
  const lowRam = props["ro.config.low_ram"];
  const memGb = memMb
    ? `${Math.max(1, Math.round(Number(memMb) / 1024))} GB`
    : "";
  const goText =
    lowRam === "true" ? "Go" : lowRam === "false" ? "Standard" : "";
  const memParts = [memGb, goText].filter(Boolean);
  if (memParts.length) {
    cards.push({
      id: "memory",
      labelKey: "selftest.cddSummary.memory",
      value: memParts.join(" · "),
      alert: alertKeys?.has("ro.config.low_ram"),
    });
  }

  const clientId = props["ro.com.google.clientidbase"];
  if (clientId) {
    cards.push({
      id: "clientId",
      labelKey: "selftest.cddSummary.clientId",
      value: clientId,
      alert: Array.from(alertKeys ?? []).some((k) =>
        k.startsWith("ro.com.google.clientidbase"),
      ),
    });
  }

  return cards;
}
