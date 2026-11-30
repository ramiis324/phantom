/* Scramjet service worker for the site loader.
   The controller routes proxied requests through this worker, so it has to
   live at the root to see every page the loader opens. */
/* Relative, not "/controller/...": the site is served from a subpath on
   GitHub Pages (/phantom/), where an absolute path looks at the domain root
   and the worker fails to evaluate. */
importScripts(new URL("controller/controller.sw.js", self.location).href);

self.addEventListener("install", () => {
	self.skipWaiting();
});

self.addEventListener("activate", (e) => {
	e.waitUntil(self.clients.claim());
});

self.addEventListener("message", (e) => {
	if (e.data === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (e) => {
	if ($scramjetController.shouldRoute(e)) {
		e.respondWith($scramjetController.route(e));
	}
});
