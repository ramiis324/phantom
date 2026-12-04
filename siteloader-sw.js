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

/* A proxied page's worker works out its own addresses from its origin,
   which is this shell, not the site. A request like that matches no proxy
   prefix, so it is left to the shell's own 404: the worker gets an HTML
   page where it expected the site, and the site reports a broken reply.
   The fetch itself cannot be answered here, but the page can be told which
   address arrived, and that names the request that went to the wrong place. */
async function reportStray(e) {
	try {
		const client = e.clientId ? await clients.get(e.clientId) : null;
		if (!client || String(client.url || "").indexOf("blob:") !== 0) return;
		const url = e.request.url;
		for (const each of await clients.matchAll()) {
			if (String(each.url || "").indexOf("blob:") === 0) continue;
			each.postMessage({ phantomStrayRequest: url });
		}
	} catch (err) {}
}

self.addEventListener("fetch", (e) => {
	if ($scramjetController.shouldRoute(e)) {
		e.respondWith($scramjetController.route(e));
		return;
	}
	e.waitUntil(reportStray(e));
});

