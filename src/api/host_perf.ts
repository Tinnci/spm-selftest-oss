import { call, desktop } from "./transport";

export type HostPerfTier = "low" | "normal" | "high";
export type HostPerfModePref = "auto" | "low" | "normal";

export interface HostPerfProfile {
  tier: HostPerfTier;
  staticScore: number;
  logicalCores: number;
  totalRamMb: number;
  availRamMb: number;
  memoryLoadPct: number;
  diskHasSeekPenalty: boolean | null;
  reasons: string[];
}

export function browserFallbackProfile(): HostPerfProfile {
  const nav =
    typeof navigator !== "undefined"
      ? (navigator as Navigator & { deviceMemory?: number })
      : undefined;
  const logicalCores =
    typeof nav?.hardwareConcurrency === "number" && nav.hardwareConcurrency > 0
      ? Math.floor(nav.hardwareConcurrency)
      : 4;
  const totalRamMb =
    typeof nav?.deviceMemory === "number" && nav.deviceMemory > 0
      ? Math.round(nav.deviceMemory * 1024)
      : 0;

  const reasons: string[] = [];
  const lowRamOverride = totalRamMb > 0 && totalRamMb <= 4096;
  const fewCoresOverride = logicalCores <= 2;
  if (lowRamOverride) reasons.push("low_ram");
  if (fewCoresOverride) reasons.push("few_cores");

  const ramScore =
    totalRamMb === 0
      ? 20
      : totalRamMb <= 4096
        ? 0
        : totalRamMb <= 8192
          ? 15
          : totalRamMb <= 16384
            ? 28
            : 35;
  const coreScore =
    logicalCores <= 2
      ? 0
      : logicalCores <= 4
        ? 15
        : logicalCores <= 8
          ? 24
          : 30;
  const staticScore = Math.min(100, ramScore + coreScore + 12 + 15);

  const tier: HostPerfTier =
    lowRamOverride || fewCoresOverride || staticScore < 40
      ? "low"
      : staticScore >= 75
        ? "high"
        : "normal";

  return {
    tier,
    staticScore,
    logicalCores,
    totalRamMb,
    availRamMb: 0,
    memoryLoadPct: 0,
    diskHasSeekPenalty: null,
    reasons,
  };
}

export async function hostPerfProfile(): Promise<HostPerfProfile> {
  if (!desktop()) {
    return browserFallbackProfile();
  }
  try {
    const profile = await call<HostPerfProfile>("host_perf_profile");
    if (profile && typeof profile.tier === "string") {
      return profile;
    }
    return browserFallbackProfile();
  } catch {
    return browserFallbackProfile();
  }
}
