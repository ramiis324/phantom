/* ============================================================================
   phantom.html — the loader that ships as the download.
   ----------------------------------------------------------------------------
   This is the code that runs inside phantom.html (stored there obfuscated, see
   gen-phantom.mjs). It is the mirror loader with one change: a download lives on
   the user's disk, so links between pages cannot be plain relative paths (there
   is no server to map them). Every page link is pointed back at this same file
   with the page it wants in the hash — phantom.html#/login.html — and the page
   itself is fetched from the repo at load time, so one download keeps getting
   the current build.

   Resource URLs (css, js, images) are pointed at whichever copy answered.
   ============================================================================ */
(function () {
	"use strict";

	/* The copies of the site, best first. Pages and every resource come from the
	   one that answers, so a blocked copy costs one failed request. */
	var BASES = [
		"https://ramiis324.github.io/phantom/",
		/* Whole copies of the same branch on hosts that are not GitHub, so a
		   network that blocks github.io still gets a page and every resource
		   from one of them. Both send Access-Control-Allow-Origin: * through the
		   _headers file in the repo, which this cross-origin fetch needs. */
		"https://phantom.runger324.workers.dev/",
		"https://phantom-fr27.netlify.app/",
		"https://raw.githack.com/ramiis324/phantom/main/",
		"https://cdn.statically.io/gh/ramiis324/phantom/main/",
		"https://cdn.jsdelivr.net/gh/ramiis324/phantom@main/"
	];

	/* This file, without a search or a hash: every page link starts with it. */
	var SELF = location.href.split(/[?#]/)[0];
	var REPO = BASES[0];
	/* The directory this visit's resources resolve against. */
	var pageDir = "";

	try {
		var pinned = new URL(location.href).searchParams.get("repo");
		if (pinned && /^https?:\/\//i.test(pinned)) {
			pinned = pinned.replace(/\/?$/, "/");
			BASES = [pinned].concat(BASES.filter(function (b) { return b !== pinned; }));
			REPO = pinned;
		}
	} catch (e) {}

	function esc(text) {
		return String(text).replace(/[<>&"]/g, function (c) {
			return { "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c];
		});
	}

	function fail(html) {
		var ring = document.getElementById("ring");
		var msg = document.getElementById("msg");
		if (ring) ring.style.display = "none";
		if (msg) msg.innerHTML = html;
	}

	/* --- the page this load asks for ------------------------------------- */
	function pageFromHash(hash) {
		var value = String(hash || "").replace(/^#\/?/, "");
		if (!value) return "index.html";
		var cut = value.indexOf("?");
		var file = cut === -1 ? value : value.slice(0, cut);
		if (!file || file.indexOf("..") !== -1 || !/[^\/\\]\.html?$/i.test(file)) return "index.html";
		return file.replace(/^\/+/, "");
	}

	function hashQuery(hash) {
		var value = String(hash || "");
		var cut = value.indexOf("?");
		return cut === -1 ? "" : value.slice(cut);
	}

	/* The page's own query string is kept in the real URL, where page scripts
	   read it (player.html?2048, siteloader.html?s=tiktok). */
	var hashPage = pageFromHash(location.hash);
	var path = hashPage + (location.search || hashQuery(location.hash));

	/* A hash that carries a query is moved into the URL once, so the page it
	   names can read its parameters. */
	if (!location.search && hashQuery(location.hash)) {
		location.replace(SELF + hashQuery(location.hash) + "#/" + hashPage);
		return;
	}

	/* --- resource URLs ---------------------------------------------------- */
	function absolute(url) {
		if (!url) return url;
		var value = String(url).trim();
		/* A template placeholder is filled in at runtime, not a path. */
		if (!value || value.indexOf("${") !== -1) return url;
		if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(value)) return url;
		if (value.charAt(0) === "/") return REPO + value.replace(/^\/+/, "");
		return pageDir + value.replace(/^\.\//, "");
	}

	var TAGS = /<(script|link|img|source|video|audio|iframe|embed|track|input)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;

	function rewriteTags(html) {
		return html.replace(TAGS, function (tag, name, attrs) {
			attrs = attrs
				.replace(/(\s(?:src|poster|data-src)\s*=\s*")([^"]*)(")/gi, function (m, a, v, b) {
					return a + absolute(v) + b;
				})
				.replace(/(\s(?:src|poster|data-src)\s*=\s*')([^']*)(')/gi, function (m, a, v, b) {
					return a + absolute(v) + b;
				})
				.replace(/(\shref\s*=\s*")([^"]*)(")/gi, function (m, a, v, b) {
					return a + absolute(v) + b;
				})
				.replace(/(\shref\s*=\s*')([^']*)(')/gi, function (m, a, v, b) {
					return a + absolute(v) + b;
				})
				.replace(/(\ssrcset\s*=\s*")([^"]*)(")/gi, function (m, a, v, b) {
					return a + v.split(",").map(function (part) {
						var bits = part.trim().split(/\s+/);
						if (bits[0]) bits[0] = absolute(bits[0]);
						return bits.join(" ");
					}).join(", ") + b;
				});
			return "<" + name + attrs + ">";
		});
	}

	/* A link to another page of the site becomes a link to this file, with the
	   page in the hash. External links, in-page anchors and file downloads are
	   left exactly as they are. */
	function selfLink(url) {
		var value = String(url == null ? "" : url).trim();
		if (!value) return null;
		if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)) return null;
		if (value.charAt(0) === "#") return null;
		var cut = value.search(/[?#]/);
		var file = cut === -1 ? value : value.slice(0, cut);
		var rest = cut === -1 ? "" : value.slice(cut);
		if (!/\.html?$/i.test(file)) return null;
		file = file.replace(/^\.\//, "").replace(/^\/+/, "");
		if (file.indexOf("..") !== -1) return null;
		rest = rest.replace(/#.*$/, "");
		return SELF + rest + "#/" + file;
	}

	function rewriteLinks(html) {
		return html.replace(/<a\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi, function (tag, attrs) {
			var next = attrs
				.replace(/(\shref\s*=\s*")([^"]*)(")/i, function (m, a, v, b) {
					var link = selfLink(v);
					return a + (link === null ? v : link) + b;
				})
				.replace(/(\shref\s*=\s*')([^']*)(')/i, function (m, a, v, b) {
					var link = selfLink(v);
					return a + (link === null ? v : link) + b;
				});
			return "<a" + next + ">";
		});
	}

	/* Pages move between views by assigning location.href — "index.html" after a
	   sign-in, "index.html?view=calls" from a call, "login.html" from the
	   messenger. From a file on disk every one of those is a missing file, and a
	   location assignment cannot be intercepted, so the inline scripts that do it
	   are rewritten to call the page's own router instead. */
	var GO_HREF = /(^|[^.\w$])(?:window\s*\.\s*)?location\s*\.\s*href\s*=\s*(["'])([^"']*\.html?[^"']*)\2/g;
	var GO_CALL = /(^|[^.\w$])location\s*\.\s*(?:assign|replace)\s*\(\s*(["'])([^"']*\.html?[^"']*)\2\s*\)/g;
	var GO_BARE = /(^|[^.\w$])(?:window\s*\.\s*)?location\s*=\s*(["'])([^"']*\.html?[^"']*)\2/g;
	/* The same thing through a variable: the player's exit button does
	   location.href = EXIT_URLS[target]. Only a plain name, dotted or indexed,
	   is taken, so nothing complicated is ever cut up. */
	var GO_VAR = /(^|[^.\w$])(?:window\s*\.\s*)?location\s*\.\s*href\s*=\s*([A-Za-z_$][\w$]*(?:\s*\[[^\]\n]{1,80}\]|\s*\.[\w$]+)*)\s*;/g;

	function rewriteGo(html) {
		function swap(match, lead, quote, url) {
			return lead + "__phantomGo(" + quote + url + quote + ")";
		}
		return html
			.replace(GO_HREF, swap)
			.replace(GO_CALL, swap)
			.replace(GO_BARE, swap)
			.replace(GO_VAR, function (match, lead, expr) {
				return lead + "__phantomGo(" + expr + ");";
			});
	}

	function markup(html) {
		return rewriteLinks(rewriteTags(html));
	}

	/* Script bodies are code, not markup: a template string inside one can hold
	   "<img src=\"...\">" that is filled in later. Only the opening <script> tag
	   is rewritten, and only for an external src. */
	var SCRIPT_BLOCK = /<script\b[^>]*>[\s\S]*?<\/script>/gi;

	function transform(html) {
		var out = "";
		var last = 0;
		var match;
		SCRIPT_BLOCK.lastIndex = 0;
		while ((match = SCRIPT_BLOCK.exec(html)) !== null) {
			out += markup(html.slice(last, match.index));
			out += rewriteGo(match[0]).replace(/^<script\b[^>]*>/i, function (open) { return rewriteTags(open); });
			last = match.index + match[0].length;
		}
		return out + markup(html.slice(last));
	}

	/* Page scripts fetch their own data with relative URLs. Inside this file a
	   relative URL would look for the file on disk, so those requests go to the
	   copy of the site that answered instead. Absolute URLs are never touched. */
	function interceptor(dir) {
		function abs(url) {
			if (typeof url !== "string" || !url) return url;
			if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(url)) return url;
			if (url.charAt(0) === "/") return dir.replace(/[^\/]*\/$/, "") + url.replace(/^\/+/, "");
			return dir + url.replace(/^\.\//, "");
		}
		var nativeFetch = window.fetch;
		if (nativeFetch) {
			window.fetch = function (input, init) {
				try {
					if (typeof input === "string") input = abs(input);
					else if (input && input.url) {
						var next = abs(input.url);
						if (next !== input.url) input = new Request(next, input);
					}
				} catch (e) {}
				return nativeFetch.call(this, input, init);
			};
		}
		if (window.XMLHttpRequest) {
			var nativeOpen = XMLHttpRequest.prototype.open;
			XMLHttpRequest.prototype.open = function () {
				try {
					if (typeof arguments[1] === "string") arguments[1] = abs(arguments[1]);
				} catch (e) {}
				return nativeOpen.apply(this, arguments);
			};
		}
	}

	/* --------------------------------------------------------------------- *
	   Signing in from a file.
	   A page opened from disk has no origin, so Supabase has nowhere to send
	   the browser back to: Google's round trip lands on the project's Site URL
	   (localhost) and dies on the state check, and a link in an email cannot
	   open a local file either. The client is patched before the page makes
	   one, so the Google button answers with a sentence instead of throwing
	   the user out of the file, and the email code keeps working because it is
	   exchanged inside this page.
	 * --------------------------------------------------------------------- */
	function fixAuth(base) {
		if (location.protocol !== "file:") return;

		function patch(client) {
			try {
				var auth = client && client.auth;
				if (!auth || !auth.signInWithOAuth || !auth.signInWithOtp) return client;
				var otp = auth.signInWithOtp.bind(auth);

				/* The wording matters: the login page maps a message it does not
				   recognise to "Something went wrong", so this one says what it is
				   in words it already knows how to explain. */
				auth.signInWithOAuth = function () {
					return Promise.resolve({
						data: { provider: "google", url: null },
						error: {
							name: "AuthError",
							status: 400,
							message: "unsupported provider in this copy: Google sign-in needs " +
								"the web version. Continue with email - the code works here."
						}
					});
				};

				/* The emailed link can only open the hosted page, so point it there;
				   the code in the same email is what works in this file. */
				auth.signInWithOtp = function (params) {
					try {
						params = params || {};
						params.options = params.options || {};
						if (!params.options.emailRedirectTo || /^(null|file:)/i.test(String(params.options.emailRedirectTo))) {
							params.options.emailRedirectTo = base + "login.html";
						}
					} catch (e) {}
					return otp(params);
				};
			} catch (e) {}
			return client;
		}

		function take(lib) {
			if (!lib || typeof lib.createClient !== "function" || lib.__fileAuth) return lib;
			var create = lib.createClient.bind(lib);
			lib.createClient = function () {
				return patch(create.apply(null, arguments));
			};
			lib.__fileAuth = true;
			return lib;
		}

		/* The Google button on the login page would otherwise leave the file for
		   Supabase's fallback address, so it answers here, in the page's own
		   message line. */
		document.addEventListener("click", function (event) {
			var target = event.target;
			if (!target || !target.closest) return;
			if (!target.closest("#google-btn")) return;
			event.preventDefault();
			event.stopImmediatePropagation();
			var box = document.getElementById("choice-msg");
			if (!box) return;
			box.textContent = "Google sign-in can only finish on the web version - the browser " +
				"won't send a login back to a file on your computer. Continue with email instead: " +
				"the code works in this copy.";
			box.classList.add("show");
		}, true);

		if (window.supabase) {
			take(window.supabase);
			return;
		}

		/* supabase-js is loaded later in the page: catch the global as it is
		   assigned, so every client made from it comes back patched. */
		var held = { lib: null };
		try {
			Object.defineProperty(window, "supabase", {
				configurable: true,
				enumerable: true,
				get: function () { return held.lib; },
				set: function (value) { held.lib = take(value); }
			});
		} catch (e) {}
	}

	/* Runs inside the written page, and has to stand on its own there: a link to
	   another page becomes a hash change on this file, and the file rebuilds
	   itself for the new page. It works on the click itself, not only on the
	   markup, because the site builds many of its links after load. */
	function routeLinks(current) {
		var base = location.href.split(/[?#]/)[0];

		/* This page came out of phantom.html, so it is the download: the site's
		   "Phantom is downloadable" card would only be offering itself. Marked
		   before the body is parsed, so the card never paints. */
		try { document.documentElement.classList.add("phantom-download"); } catch (e) {}

		/* Called by the page's rewritten navigations (see rewriteGo), and used by
		   the click handler below for anything it is given. */
		function go(url) {
			var value = String(url == null ? "" : url).trim();
			if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)) {
				location.href = value;
				return;
			}
			var cut = value.search(/[?#]/);
			var file = cut === -1 ? value : value.slice(0, cut);
			var rest = cut === -1 ? "" : value.slice(cut).replace(/#.*$/, "");
			file = file.replace(/^\.\//, "").replace(/^\/+/, "");
			if (!/\.html?$/i.test(file) || file.indexOf("..") !== -1) {
				location.href = value;
				return;
			}
			/* The query stays in the real URL, the page goes in the hash. */
			location.href = base + rest + "#/" + file;
		}
		window.__phantomGo = go;

		function pageOf(hash) {
			var value = String(hash || "").replace(/^#\/?/, "");
			if (!value) return "index.html";
			var cut = value.indexOf("?");
			var file = cut === -1 ? value : value.slice(0, cut);
			if (!file || file.indexOf("..") !== -1 || !/[^\/\\]\.html?$/i.test(file)) return "index.html";
			return file.replace(/^\/+/, "");
		}

		document.addEventListener("click", function (event) {
			if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
			if (!event.target || !event.target.closest) return;
			var link = event.target.closest("a[href]");
			if (!link || link.hasAttribute("download")) return;
			if (link.target && link.target !== "_self") return;

			var url;
			try { url = new URL(link.href, location.href); } catch (err) { return; }
			if (url.protocol !== location.protocol) return;
			/* this file itself: its hash already asks for the page */
			if (url.pathname === location.pathname) return;
			if (!/\.html?$/i.test(url.pathname)) return;

			var name = url.pathname.split("/").pop();
			if (!name) return;
			event.preventDefault();
			go(name + (url.search || ""));
		}, true);

		window.addEventListener("hashchange", function () {
			if (location.hash.indexOf("#/") !== 0) return;
			if (pageOf(location.hash) !== current) location.reload();
		});
	}

	var currentPage = pageFromHash(location.hash);

	/* A blocked host usually drops the request rather than refusing it, and a
	   dropped request never fails by itself, so each copy gets a deadline and
	   the next one is asked after it. */
	var TIMEOUT_MS = 8000;

	function get(url, init) {
		var ctl = typeof AbortController === "function" ? new AbortController() : null;
		var timer = ctl ? setTimeout(function () { ctl.abort(); }, TIMEOUT_MS) : null;
		init = init || {};
		if (ctl) init.signal = ctl.signal;
		function done() { if (timer) clearTimeout(timer); }
		return fetch(url, init).then(function (res) { done(); return res; }, function (err) { done(); throw err; });
	}

	/* Ask each copy in turn; the first that answers with a page is the copy for
	   this visit. */
	function fromBase(i) {
		if (i >= BASES.length) return Promise.reject(new Error("no copy of the site answered"));
		var base = BASES[i];
		return get(base + path, { cache: "no-store", credentials: "omit" })
			.then(function (res) {
				if (!res.ok) throw new Error(base + " answered " + res.status);
				return res.text();
			})
			.then(function (html) {
				if (!/<html[\s>]/i.test(html)) throw new Error(base + " did not return a page");
				return { base: base, html: html };
			})
			.catch(function (err) {
				if (i === BASES.length - 1) throw err;
				return fromBase(i + 1);
			});
	}

	var msg = document.getElementById("msg");
	if (msg) msg.textContent = "Starting Phantom\u2026";

	fromBase(0)
		.then(function (got) {
			REPO = got.base;
			pageDir = REPO + path.replace(/[^\/]*$/, "").replace(/\?.*$/, "");

			var html = got.html.replace(/<base\b[^>]*>/gi, "");
			html = transform(html);

			/* fixAuth first: it has to be in place before supabase-js loads. */
			var boot = "<script>(" + fixAuth.toString() + ")(" + JSON.stringify(REPO) + ");" +
				"(" + interceptor.toString() + ")(" + JSON.stringify(pageDir) + ");" +
				"(" + routeLinks.toString() + ")(" + JSON.stringify(currentPage) + ");<\/script>";
			if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, function (m) { return m + boot; });
			else html = boot + html;

			/* Written into this document, so the address bar keeps this file. */
			document.open();
			document.write(html);
			document.close();
		})
		.catch(function (err) {
			fail(
				"Could not reach the site from any copy.<br>" +
				"<small>" + esc((err && err.message) || err) + "</small><br><br>" +
				'<a href="' + SELF + '">Try again</a>'
			);
		});
})();
