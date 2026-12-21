import { readFileSync } from "node:fs";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig, type Plugin } from "vitest/config";

function textModules(): Plugin {
  return {
    name: "text-modules",
    enforce: "pre",
    load(id) {
      if (id.endsWith(".css") || id.endsWith(".sql")) {
        return `export default ${JSON.stringify(readFileSync(id, "utf8"))}`;
      }
      return null;
    },
  };
}

export default defineConfig({
  plugins: [
    textModules(),
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
    }),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
  },
});
