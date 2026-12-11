import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { defineConfig } from "astro/config";
import preact from "@astrojs/preact";

const offlineShell = {
  name: "trailwise-offline-shell",
  hooks: {
    "astro:build:done": async ({ dir }) => {
      const assets = (await readdir(new URL("./_astro/", dir))).filter((file) => /\.(css|js)$/.test(file)).sort();
      const assetPaths = JSON.stringify(assets.map((file) => `/_astro/${file}`));
      const workerPath = new URL("./sw.js", dir);
      const [worker, html] = await Promise.all([readFile(workerPath, "utf8"), readFile(new URL("./index.html", dir))]);
      const version = createHash("sha256").update(worker).update(html).update(assetPaths).digest("hex").slice(0, 16);
      await writeFile(workerPath, worker
        .replace('const BUILD_ID = "dev";', `const BUILD_ID = "${version}";`)
        .replace("const BUILD_ASSETS = [];", `const BUILD_ASSETS = ${assetPaths};`));
    }
  }
};

export default defineConfig({
  integrations: [preact(), offlineShell],
  output: "static",
  vite: {
    build: {
      cssCodeSplit: true,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes("uplot")) return "charts";
          }
        }
      }
    }
  }
});
