/* Racha Quest — service worker (escrito a mano, sin dependencias).
 *
 * Estrategias:
 *  - Páginas (navegación): red primero con límite de 3 s; sin red → copia en caché.
 *  - /_next/static/* (JS, CSS, fuentes con hash): caché primero (nunca cambian).
 *  - Datos RSC de Next (navegación interna): red primero, caché de respaldo.
 *  - Otros archivos propios (íconos, manifest): caché y se refresca en segundo plano.
 *  - Supabase y cualquier otro dominio: no se tocan (la app tiene su propia cola offline).
 *
 * Cambia VERSION para forzar una limpieza de cachés.
 */
const VERSION = "rq-v2";
const STATIC = `${VERSION}-static`;
const PAGES = `${VERSION}-pages`;
const ROUTES = ["/", "/reto", "/habitos", "/historial", "/login"];
const ASSETS = [
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/maskable-512.png",
  "/icons/apple-touch-icon.png",
  "/icons/favicon-32.png",
  "/entrenador.webp",
  "/zelda.webp",
  "/nala.webp",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const stat = await caches.open(STATIC);
      const pages = await caches.open(PAGES);
      await stat.addAll(ASSETS).catch(() => {});
      // Precarga cada pantalla y los JS/CSS que su HTML referencia,
      // para que la app abra sin conexión desde la primera instalación.
      await Promise.all(
        ROUTES.map(async (route) => {
          try {
            const res = await fetch(route, { cache: "reload" });
            if (!res.ok) return;
            await pages.put(route, res.clone());
            const html = await res.text();
            const urls = new Set([...html.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+)"/g)].map((m) => m[1]));
            await Promise.all([...urls].map((u) => stat.add(u).catch(() => {})));
          } catch {
            /* sin red durante la instalación: se llenará con el uso */
          }
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

function timeout(ms) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms));
}

async function cacheFirst(req) {
  const hit = await caches.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) (await caches.open(STATIC)).put(req, res.clone());
  return res;
}

async function networkFirstPage(req) {
  const url = new URL(req.url);
  const key = url.pathname; // ignora ?h=… para que /reto?h=x use la copia de /reto
  const cache = await caches.open(PAGES);
  try {
    const res = await Promise.race([fetch(req), timeout(3000)]);
    if (res.ok) cache.put(key, res.clone());
    return res;
  } catch {
    return (await cache.match(key)) || (await cache.match("/")) || Response.error();
  }
}

async function networkFirstData(req) {
  const cache = await caches.open(PAGES);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    const hit = await cache.match(req);
    if (hit) return hit;
    throw new Error("offline");
  }
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(STATIC);
  const hit = await cache.match(req);
  const update = fetch(req)
    .then((res) => {
      if (res.ok) cache.put(req, res.clone());
      return res;
    })
    .catch(() => hit);
  return hit || update;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Supabase, Google Fonts, etc.
  if (url.pathname === "/sw.js") return;

  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(cacheFirst(req));
  } else if (req.mode === "navigate") {
    event.respondWith(networkFirstPage(req));
  } else if (req.headers.get("RSC") === "1" || url.searchParams.has("_rsc")) {
    event.respondWith(networkFirstData(req));
  } else {
    event.respondWith(staleWhileRevalidate(req));
  }
});
