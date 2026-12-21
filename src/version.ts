import pkg from "../package.json";

export type BuildInfo = {
  version: string;
  sha: string;
  deployed_at: string;
};

export function shortSha(value: string | undefined): string {
  const raw = (value ?? "").trim();
  if (!raw) return "dev";
  return raw.slice(0, 7);
}

export function buildInfo(env: { BUILD_SHA?: string; BUILD_TIME?: string }): BuildInfo {
  return {
    version: pkg.version,
    sha: shortSha(env.BUILD_SHA),
    deployed_at: (env.BUILD_TIME ?? "").trim(),
  };
}

export function formatBuildLabel(info: BuildInfo, timeZone: string): string {
  const base = `v${info.version} · ${info.sha}`;
  if (!info.deployed_at) return base;
  const date = new Date(info.deployed_at);
  if (Number.isNaN(date.getTime())) return base;
  const stamp = new Intl.DateTimeFormat("en-US", {
    timeZone, month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    hourCycle: "h23", timeZoneName: "short",
  });
  return `${base} · ${stamp.format(date)}`;
}
