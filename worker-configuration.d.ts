declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    IMAGE_HOSTS?: string;
    TIME_ZONE?: string;
    INGEST_ACCESS?: string;
    INGEST_TOKEN?: string;
    ACCESS_TEAM_DOMAIN?: string;
    ACCESS_AUD?: string;
    ACCESS_EMAIL?: string;
    DEV_BYPASS_AUTH?: string;
    BUILD_SHA?: string;
    BUILD_TIME?: string;
  }
}
