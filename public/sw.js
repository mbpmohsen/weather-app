// The Astro production build fills in the revision and the complete list of script and style chunks.
const BUILD_ID = "dev";
const BUILD_ASSETS = [];
const SHELL_PREFIX = "trailwise-shell-";
const SHELL_CACHE = `${SHELL_PREFIX}${BUILD_ID}`;
const TILE_CACHE = "trailwise-tiles-v2";
const MAX_TILES = 400; // ~8 MB at ~20 KB a tile
const SHELL = ["/", "/manifest.webmanifest", "/icons/icon.svg", ...BUILD_ASSETS];

self.addEventListener("install", (event) => {
  const requests = SHELL.map((path) => new Request(path, { cache: path === "/" ? "reload" : "default" }));
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.addAll(requests)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys
        .filter((key) => (key.startsWith(SHELL_PREFIX) && key !== SHELL_CACHE) || key === "trailwise-static-v1")
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

async function trimTiles() {
  const cache = await caches.open(TILE_CACHE);
  const keys = await cache.keys();
  // Cache keys come back in insertion order, so the oldest go first.
  await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_TILES)).map((key) => cache.delete(key)));
}

async function tile(request) {
  const cache = await caches.open(TILE_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    // Tiles are cross-origin; opaque responses are fine to cache for <img>.
    if (response.ok || response.type === "opaque") {
      await cache.put(request, response.clone());
      trimTiles();
    }
    return response;
  } catch {
    return new Response("", { status: 504, statusText: "offline" });
  }
}

async function shellResource(request, cachedKey = request) {
  const cache = await caches.open(SHELL_CACHE);
  return (await cache.match(cachedKey)) || fetch(request);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);

  if (url.hostname === "tile.openstreetmap.org") {
    event.respondWith(tile(request));
    return;
  }
  if (url.origin !== self.location.origin) return; // forecasts are cached by the app itself
  if (request.mode === "navigate") {
    // Keep serving the installed build until the new worker has all its chunks and takes over.
    if (url.pathname === "/" || url.pathname === "/index.html") event.respondWith(shellResource(request, "/"));
    return;
  }
  if (SHELL.includes(url.pathname)) event.respondWith(shellResource(request));
});
