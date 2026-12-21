import { isPublicHost } from "./post.ts";

export type Config = {
  timeZone: string;
  imageHosts: ReadonlySet<string>;
  ingestAccess: "service-token" | "bypass";
};

export function configFromEnv(env: { TIME_ZONE?: string; IMAGE_HOSTS?: string; INGEST_ACCESS?: string }): Config {
  const timeZone = env.TIME_ZONE?.trim() || "UTC";
  try {
    if (!/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(timeZone)) throw new Error();
    new Intl.DateTimeFormat("en-US", { timeZone });
  } catch {
    throw new Error("Invalid TIME_ZONE. Use an IANA timezone such as UTC.");
  }
  const imageHosts = new Set<string>();
  if (env.IMAGE_HOSTS) {
    for (const value of env.IMAGE_HOSTS.split(",")) {
      const host = value.trim().toLowerCase();
      if (!host) continue;
      if (!isPublicHost(host) || new URL("https://" + host).hostname !== host) {
        throw new Error("Invalid IMAGE_HOSTS. Use comma-separated public hostnames.");
      }
      imageHosts.add(host);
    }
  }
  const ingestAccess = env.INGEST_ACCESS?.trim() || "service-token";
  if (ingestAccess !== "service-token" && ingestAccess !== "bypass") throw new Error("Invalid INGEST_ACCESS");
  return { timeZone, imageHosts, ingestAccess };
}
