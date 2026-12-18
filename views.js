/* Anonymous page-view counter.
 * Sends one view per page load to Supabase (RPC track_view). The visitor
 * id is a random browser id kept in localStorage, not the account id, so
 * views from mirrors and signed-out visitors all count together. */
(function () {
	"use strict";
	try {
		if (location.protocol !== "http:" && location.protocol !== "https:") return;
		var url = window.SUPABASE_URL;
		var key = window.SUPABASE_ANON_KEY;
		if (!url || !key) return;

		var visitor = "";
		try {
			visitor = localStorage.getItem("rcdn-visitor") || "";
			if (!/^[A-Za-z0-9_-]{8,64}$/.test(visitor)) {
				visitor = "v" + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
				localStorage.setItem("rcdn-visitor", visitor);
			}
		} catch (e) {
			visitor = "v" + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
		}

		var path = location.pathname || "/";
		if (path.indexOf("/phantom/") === 0) path = path.slice("/phantom".length);
		else if (path === "/phantom") path = "/";
		if (path === "/index.html") path = "/";
		if (path.charAt(0) !== "/") path = "/" + path;
		path = path.slice(0, 160);
		if (/^\/stats(\.html)?$/i.test(path)) return;

		fetch(String(url).replace(/\/+$/, "") + "/rest/v1/rpc/track_view", {
			method: "POST",
			keepalive: true,
			headers: {
				"Content-Type": "application/json",
				apikey: key,
				Authorization: "Bearer " + key
			},
			body: JSON.stringify({ p_visitor: visitor, p_path: path })
		}).catch(function () {});
	} catch (e) {}
})();
