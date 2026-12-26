/**
 * Keeps the app itself on the phone, so that it opens without a connection. It never touches /api, so no
 * result, photo or name passes through it. Unsent results are handled in src/client/outbox.ts.
 */
const CACHE = "vhota-app-1";
// Browsers send scripts with other headers than this worker does. The file is the same.
const FROM_CACHE = { cacheName: CACHE, ignoreVary: true };

/** The page names its scripts and styles, and the styles name their fonts. */
async function keepApp() {
  const cache = await caches.open(CACHE);
  const page = await fetch("/", { cache: "no-cache" });
  if (!page.ok) throw new Error("The app could not be fetched");
  const html = await page.clone().text();
  // A public network or a proxy can answer with a page of its own, which must not replace the app.
  if (page.redirected || !html.includes('<div id="root">') || !/src="\/assets\/[^"]+\.js"/.test(html)) throw new Error("This is not the app");
  const files = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((match) => match[1]);
  const keep = async (path) => {
    const saved = await cache.match(path);
    if (saved && path.startsWith("/assets/")) return saved;
    const response = await fetch(path);
    // A file that is gone, for example during an update, is answered with the page instead.
    if (!response.ok || response.headers.get("Content-Type")?.includes("text/html")) throw new Error(`${path} could not be fetched`);
    await cache.put(path, response.clone());
    return response;
  };
  const kept = new Set(["/", ...files]);
  for (const path of files) {
    const response = await keep(path);
    if (!/\.(css|js)$/.test(path)) continue;
    for (const [asset] of (await response.text()).matchAll(/\/assets\/[\w.-]+\.(?:woff2|svg|png|css|js)/g)) {
      if (!kept.has(asset)) await keep(asset);
      kept.add(asset);
    }
  }
  // The page goes last: until then, the version saved before still works as a whole.
  await cache.put("/", page);
  return { cache, kept };
}

self.addEventListener("install", (event) => event.waitUntil(keepApp().then(() => self.skipWaiting())));
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/") || url.pathname.startsWith("/embed/")) return;
  // The saved version opens first, as a whole and at once, however bad the signal is. The page then asks for a
  // refresh, so a new version is there the next time.
  if (request.mode === "navigate") {
    event.respondWith(caches.match("/", FROM_CACHE).then((saved) => saved ?? fetch(request)));
    return;
  }
  event.respondWith(caches.match(request, FROM_CACHE).then((saved) => saved ?? fetch(request)));
});

/** The page asks for this when it opens, so that a new version is ready for the next time. */
self.addEventListener("message", (event) => {
  if (event.data !== "refresh") return;
  event.waitUntil(
    keepApp()
      .then(async ({ cache, kept }) => {
        for (const request of await cache.keys()) if (!kept.has(new URL(request.url).pathname)) await cache.delete(request);
      })
      .catch(() => {}),
  );
});
