import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "tally-web",
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "src/server/index.ts",
    // No request logs are kept: they could identify collectors.
    observability: { enabled: false },
    triggers: [triggers.scheduled({ schedule: "17 * * * *" })],
    assets: { notFoundHandling: "single-page-application", runWorkerFirst: ["/api/*"] },
    env: {
      // The id is a placeholder. Replace it when the database is created on Cloudflare.
      DB: bindings.d1({ name: "tally-web", id: "11111111-1111-4111-8111-111111111111" }),
      PHOTOS: bindings.r2({ name: "tally-web-photos" }),
      APP_SECRET: bindings.secret(),
    },
  },
});
