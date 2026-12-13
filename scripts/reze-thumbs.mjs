// Render the wardrobe thumbnails once instead of downloading every GLB in Settings.
// Run node scripts/reze-thumbs.mjs, then open the printed URL in a WebGL browser.
import { createServer } from "vite";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ids = ["classic", "street", "sport", "cafe", "shift"];
const out = fileURLToPath(new URL("../web/public/models/thumbs/", import.meta.url));
mkdirSync(out, { recursive: true });
const saved = new Set();

const page = `<!doctype html><meta charset="utf-8"><title>Reze thumbnails</title><pre id="log">Rendering…</pre>
<script type="module">
const ids = ${JSON.stringify(ids)};
const log = document.getElementById("log");
try {
  const { outfitImages } = await import("/src/petModel.ts");
  const images = await outfitImages(ids);
  for (const id of ids) {
    const bitmap = await createImageBitmap(await (await fetch(images[id])).blob());
    const canvas = Object.assign(document.createElement("canvas"), { width: 216, height: 216 });
    canvas.getContext("2d").drawImage(bitmap, 0, 0, 216, 216);
    const blob = await new Promise(done => canvas.toBlob(done, "image/webp", .9));
    const res = await fetch("/__reze-thumbs/" + id, { method: "POST", body: blob });
    if (!res.ok) throw Error(id + " " + res.status);
    log.textContent += "\\n" + id + " " + blob.size + " B";
  }
  log.textContent += "\\nDone";
} catch (error) { log.textContent += "\\n" + error; }
</script>`;

const server = await createServer({
  configFile: fileURLToPath(new URL("../web/vite.config.ts", import.meta.url)),
  plugins: [{
    name: "reze-thumbs",
    configureServer(dev) {
      dev.middlewares.use("/__reze-thumbs", (req, res) => {
        const id = req.url.slice(1);
        if (req.method === "GET" && !id) {
          res.setHeader("content-type", "text/html");
          return res.end(page);
        }
        if (req.method !== "POST" || !ids.includes(id)) { res.statusCode = 404; return res.end(); }
        const chunks = [];
        req.on("data", chunk => chunks.push(chunk));
        req.on("end", () => {
          writeFileSync(out + id + ".webp", Buffer.concat(chunks));
          res.end("ok");
          saved.add(id);
          console.log("Saved", id);
          if (saved.size === ids.length) setTimeout(() => server.close().then(() => process.exit(0)), 200);
        });
      });
    },
  }],
});
await server.listen();
console.log("Open " + server.resolvedUrls.local[0] + "__reze-thumbs");
