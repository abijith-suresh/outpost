import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

// Never inline assets: the manager CSP forbids data: URIs, so fonts must ship as files.
export default defineConfig({ plugins: [solid()], base: "/", build: { assetsInlineLimit: 0 } });
