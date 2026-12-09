import { defineConfig } from "astro/config";

// Vercel exposes the production domain at build time, so canonical and
// Open Graph URLs follow the deployed site without hardcoding it here.
const productionHost = process.env.VERCEL_PROJECT_PRODUCTION_URL;

export default defineConfig({
  site: productionHost ? `https://${productionHost}` : "http://localhost:4321",
  trailingSlash: "always",
});
