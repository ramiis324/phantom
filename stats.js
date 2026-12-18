/* stats.js — owner-only statistics dashboard (stats.html).
 *
 * Data comes from the Supabase RPC `stats_overview()` (see stats-schema.sql).
 * Until that SQL is installed the page falls back to reading the public
 * tables directly so account/message totals still show.
 *
 * The view chart uses Supabase Realtime presence ("rcdn-online", the same
 * channel online.js uses) so "Online now" matches the pill on the site.
 */
(function () {
	"use strict";

	var OWNER_EMAILS = ["phantom63457@gmail.com"];
	var SVG_NS = "http://www.w3.org/2000/svg";
	var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
	var AVATAR_COLORS = ["#8ef04a", "#4fc3f7", "#ff6fb5", "#ffd166", "#b388ff", "#ff8a5c", "#5eead4"];
	var REFRESH_MS = 60000;

	var state = {
		sb: null,
		session: null,
		user: null,
		overview: null,
		mode: "live",
		signinEmail: "",
		ribbonMode: "views",
		loadedAt: 0,
		loading: false,
		chart: null,
		gameNames: {},
		gameNamesLoaded: false,
		presence: { channel: null, selfTracked: false, count: null, started: false }
	};

	/* ------------------------------------------------------------------ */
	/* Small helpers                                                       */
	/* ------------------------------------------------------------------ */

	function $(id) { return document.getElementById(id); }

	function num(v) {
		v = Number(v);
		return isFinite(v) ? v : 0;
	}

	function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
	function r2(n) { return Math.round(n * 100) / 100; }

	function fmtNum(n) {
		return Math.round(num(n)).toLocaleString("en-US");
	}

	function fmtBig(n) {
		n = Math.round(num(n));
		if (n >= 1000000) {
			var m = n / 1000000;
			return (m >= 10 ? Math.round(m) : Math.round(m * 10) / 10) + "M";
		}
		if (n >= 100000) return Math.round(n / 1000) + "k";
		return n.toLocaleString("en-US");
	}

	function fmtDuration(seconds) {
		var total = Math.max(0, Math.round(num(seconds) / 60));
		if (total < 1) return "0m";
		var h = Math.floor(total / 60);
		var m = total % 60;
		if (h > 0) return m > 0 ? h + "h " + m + "m" : h + "h";
		return m + "m";
	}

	function fmtDeltaLabel(today, yesterday) {
		today = num(today);
		yesterday = num(yesterday);
		if (yesterday <= 0) {
			if (today <= 0) return { text: "\u2014", cls: "flat" };
			return { text: "New", cls: "up" };
		}
		var pct = Math.round(((today - yesterday) / yesterday) * 100);
		if (pct > 0) return { text: "+" + pct + "%", cls: "up" };
		if (pct < 0) return { text: pct + "%", cls: "down" };
		return { text: "0%", cls: "flat" };
	}

	function setDelta(node, info) {
		if (!node) return;
		node.textContent = info.text;
		node.className = "delta " + info.cls;
	}

	function setBig(id, n) {
		var node = $(id);
		if (!node) return;
		node.textContent = fmtBig(n);
		node.title = fmtNum(n);
	}

	function utcDayKey(d) {
		return d.toISOString().slice(0, 10);
	}

	function lastNDays(n, endDay) {
		var end = endDay || utcDayKey(new Date());
		var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(end);
		var base = m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : Date.now();
		var out = [];
		for (var i = n - 1; i >= 0; i--) {
			out.push(new Date(base - i * 86400000).toISOString().slice(0, 10));
		}
		return out;
	}

	function shortDay(day) {
		var p = String(day || "").split("-");
		if (p.length !== 3) return String(day || "");
		var m = Number(p[1]);
		return (MONTHS[m - 1] || "") + " " + Number(p[2]);
	}

	function relativeTime(iso) {
		var t = Date.parse(iso || "");
		if (!isFinite(t)) return "";
		var s = Math.floor(Math.max(0, Date.now() - t) / 1000);
		if (s < 45) return "just now";
		if (s < 3600) return Math.max(1, Math.floor(s / 60)) + "m ago";
		if (s < 86400) return Math.floor(s / 3600) + "h ago";
		if (s < 7 * 86400) return Math.floor(s / 86400) + "d ago";
		var d = new Date(t);
		return (MONTHS[d.getUTCMonth()] || "") + " " + d.getUTCDate();
	}

	function gameLabel(clean) {
		var s = String(clean == null ? "" : clean).trim();
		if (!s) return "Unknown";
		if (state.gameNames && state.gameNames[s]) return state.gameNames[s];
		return s.charAt(0).toUpperCase() + s.slice(1);
	}

	/* The playtime keys are normalised ("adanceoffireice"), so read the real
	   names from the home page's game list once. On a mirror copy without the
	   list the capitalised key is used instead. */
	function loadGameNames() {
		if (typeof fetch !== "function" || typeof DOMParser !== "function") return;
		fetch("index.html", { cache: "force-cache" }).then(function (r) {
			if (!r || !r.ok) return null;
			return r.text();
		}).then(function (text) {
			if (!text || text.length < 20000) return;
			var doc = new DOMParser().parseFromString(text, "text/html");
			var rows = doc.querySelectorAll(".game-row[data-clean]");
			if (!rows.length) return;
			var map = {};
			for (var i = 0; i < rows.length; i++) {
				var clean = rows[i].getAttribute("data-clean");
				var nameEl = rows[i].querySelector(".name");
				var name = nameEl ? String(nameEl.textContent || "").trim() : "";
				if (clean && name && !map[clean]) map[clean] = name.slice(0, 60);
			}
			state.gameNames = map;
			if (state.overview) renderGames(state.overview.top_games);
		}).catch(function () {});
	}

	function pageLabel(path) {
		var p = String(path == null ? "/" : path).trim() || "/";
		if (p === "/" || p === "/index.html") return "Home";
		p = p.replace(/^\/+/, "");
		if (p === "player.html") return "Player page";
		if (p === "flash.html") return "Flash page";
		return p || "Home";
	}

	function svgEl(tag, attrs) {
		var n = document.createElementNS(SVG_NS, tag);
		if (attrs) {
			for (var k in attrs) {
				if (Object.prototype.hasOwnProperty.call(attrs, k)) n.setAttribute(k, attrs[k]);
			}
		}
		return n;
	}

	function nameColor(name) {
		var s = String(name || "");
		var h = 0;
		for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
		return AVATAR_COLORS[h % AVATAR_COLORS.length];
	}

	/* ------------------------------------------------------------------ */
	/* Auth messages                                                       */
	/* ------------------------------------------------------------------ */

	function authMessage(err) {
		var msg = String((err && (err.message || err.error_description || err.msg)) || "").trim();
		var low = msg.toLowerCase();
		if (!low) return "Something went wrong. Try again.";
		if (low.indexOf("provider is not enabled") !== -1 || low.indexOf("unsupported provider") !== -1) {
			return "Google sign-in is not available right now. Use email instead.";
		}
		if (low.indexOf("only request this after") !== -1 || low.indexOf("for security purposes") !== -1) {
			var m = msg.match(/(\d+)\s*(?:seconds?|s)\b/i);
			var secs = m ? Number(m[1]) : 0;
			return "A code was just sent. Check your inbox" + (secs > 1 ? ", or wait " + secs + "s" : ", or wait a moment") + " before asking for another.";
		}
		if (low.indexOf("rate limit") !== -1 || low.indexOf("too many") !== -1 || low.indexOf("over_email_send_rate_limit") !== -1) {
			return "Too many codes requested. Wait a minute, then try again.";
		}
		if (low.indexOf("error sending") !== -1) {
			return "We could not send the email. Try again in a moment.";
		}
		if (low.indexOf("redirect") !== -1 || low.indexOf("not allowed") !== -1 || low.indexOf("invalid url") !== -1) {
			return "Sign-in could not start. Reload the page and try again.";
		}
		if ((low.indexOf("invalid") !== -1 || low.indexOf("expired") !== -1) && (low.indexOf("token") !== -1 || low.indexOf("otp") !== -1 || low.indexOf("code") !== -1)) {
			return "That code is wrong or has expired. Ask for a new one.";
		}
		if (low.indexOf("email") !== -1 && (low.indexOf("invalid") !== -1 || low.indexOf("valid") !== -1)) {
			return "That email does not look right.";
		}
		return msg;
	}

	function isRateLimitError(err) {
		var msg = String((err && (err.message || err.error_description)) || "");
		return /rate limit|too many|only request this after|for security purposes|over_email_send_rate_limit/i.test(msg);
	}

	function setLockMsg(text, kind) {
		var node = $("lock-msg");
		if (!node) return;
		node.textContent = text || "";
		node.className = "lock-msg" + (kind ? " is-" + kind : "");
	}

	/* ------------------------------------------------------------------ */
	/* Views: lock / skeleton / dashboard                                  */
	/* ------------------------------------------------------------------ */

	function showView(kind) {
		$("lock-view").hidden = kind !== "lock";
		$("skeleton-view").hidden = kind !== "skeleton";
		$("dashboard-view").hidden = kind !== "dashboard";
		if (kind === "dashboard") {
			startPresence();
			renderOnlineNow();
		} else if (kind === "lock") {
			disconnectPresence();
		}
	}

	function clearError() {
		var b = $("error-banner");
		if (b) b.hidden = true;
	}

	function hideBanners() {
		clearError();
		var f = $("fallback-banner");
		if (f) f.hidden = true;
	}

	function showError(message) {
		var b = $("error-banner");
		var t = $("error-text");
		if (t) t.textContent = message || "Something went wrong.";
		if (b) b.hidden = false;
		if (!state.overview) showView("none");
	}

	function showLock() {
		hideBanners();
		$("signout-btn").hidden = true;
		$("refresh-btn").hidden = true;
		$("updated-pill").hidden = true;
		$("notallowed-box").hidden = true;
		$("signin-options").hidden = false;
		$("code-form").hidden = true;
		$("lock-title").textContent = "Owner stats";
		var desc = $("lock-desc");
		desc.hidden = false;
		desc.textContent = "Sign in with the owner account to see Phantom's numbers.";
		setLockMsg("", "");
		showView("lock");
	}

	function showNotAllowed(setup) {
		hideBanners();
		$("signout-btn").hidden = false;
		$("refresh-btn").hidden = true;
		$("updated-pill").hidden = true;
		var email = (state.user && state.user.email) || "this account";
		$("signin-options").hidden = true;
		$("code-form").hidden = true;
		$("notallowed-box").hidden = false;
		var desc = $("lock-desc");
		desc.hidden = true;
		$("lock-title").textContent = "Owner stats";
		$("notallowed-text").textContent = setup
			? "Signed in as " + email + ". Stats are not set up yet, and this account is not on the owner list. Sign in with phantom63457@gmail.com instead."
			: "Signed in as " + email + ". This account cannot view stats. Add this email to stats_admins in Supabase, or sign in with another account.";
		setLockMsg("", "");
		showView("lock");
	}

	/* ------------------------------------------------------------------ */
	/* Sign-in actions                                                     */
	/* ------------------------------------------------------------------ */

	async function onGoogle() {
		if (!state.sb) return;
		setLockMsg("", "");
		var btn = $("google-btn");
		btn.disabled = true;
		try {
			var res = await state.sb.auth.signInWithOAuth({
				provider: "google",
				options: { redirectTo: location.origin + location.pathname }
			});
			if (res && res.error) {
				setLockMsg(authMessage(res.error), "error");
				btn.disabled = false;
				return;
			}
			/* Success navigates away. Re-enable in case the browser blocks it. */
			setTimeout(function () { btn.disabled = false; }, 5000);
		} catch (e) {
			setLockMsg(authMessage(e), "error");
			btn.disabled = false;
		}
	}

	async function onSendCode() {
		var input = $("email-input");
		var email = String(input.value || "").trim().toLowerCase();
		if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
			setLockMsg("Enter a valid email address.", "error");
			input.focus();
			return;
		}
		state.signinEmail = email;
		setLockMsg("", "");
		var btn = $("send-code-btn");
		var old = btn.textContent;
		btn.disabled = true;
		btn.textContent = "Sending\u2026";
		try {
			var res = await state.sb.auth.signInWithOtp({
				email: email,
				options: { shouldCreateUser: true }
			});
			if (res && res.error) {
				setLockMsg(authMessage(res.error), "error");
				if (isRateLimitError(res.error)) $("code-form").hidden = false;
			} else {
				$("code-form").hidden = false;
				setLockMsg("Code sent to " + email + ". Check your inbox.", "ok");
				var code = $("code-input");
				if (code) { code.value = ""; code.focus(); }
			}
		} catch (e) {
			setLockMsg(authMessage(e), "error");
		} finally {
			btn.disabled = false;
			btn.textContent = old;
		}
	}

	async function onVerifyCode() {
		var input = $("code-input");
		var digits = String(input.value || "").replace(/\D/g, "");
		var email = state.signinEmail || String($("email-input").value || "").trim().toLowerCase();
		if (!email) {
			setLockMsg("Enter your email first.", "error");
			return;
		}
		if (digits.length < 6 || digits.length > 10) {
			setLockMsg("Enter the full code from the email.", "error");
			input.focus();
			return;
		}
		setLockMsg("", "");
		var btn = $("verify-btn");
		var old = btn.textContent;
		btn.disabled = true;
		btn.textContent = "Checking\u2026";
		try {
			var res = await state.sb.auth.verifyOtp({ email: email, token: digits, type: "email" });
			if (res && res.error) {
				setLockMsg(authMessage(res.error), "error");
				return;
			}
			setLockMsg("Signed in. Loading stats\u2026", "ok");
			await init();
		} catch (e) {
			setLockMsg(authMessage(e), "error");
		} finally {
			btn.disabled = false;
			btn.textContent = old;
		}
	}

	async function signOut() {
		disconnectPresence();
		try { await state.sb.auth.signOut(); } catch (e) {}
		state.session = null;
		state.user = null;
		state.overview = null;
		state.loadedAt = 0;
		location.reload();
	}

	/* ------------------------------------------------------------------ */
	/* Data loading                                                        */
	/* ------------------------------------------------------------------ */

	function isNotAllowed(err) {
		if (!err) return false;
		var msg = String(err.message || err.details || "");
		return /not allowed|not an admin|not_owner|stats_admins/i.test(msg) ||
			(err.code === "P0001" && /not allowed|admin/i.test(msg));
	}

	function isMissingFunction(err) {
		if (!err) return false;
		var code = String(err.code || "");
		if (code === "PGRST202" || code === "42883" || code === "PGRST205") return true;
		return /could not find the function|does not exist|schema cache/i.test(String(err.message || ""));
	}

	function readableError(err) {
		var msg = String((err && (err.message || err.details || err.hint)) || "").trim();
		if (!msg) return "Could not load stats. Try again.";
		if (/failed to fetch|networkerror|load failed/i.test(msg)) {
			return "Could not reach the stats service. Check your connection and try again.";
		}
		return "Could not load stats: " + msg;
	}

	async function init() {
		hideBanners();
		setLockMsg("", "");
		var sess = null;
		try {
			var r = await state.sb.auth.getSession();
			sess = (r && r.data && r.data.session) || null;
		} catch (e) {
			sess = null;
		}
		state.session = sess;
		state.user = (sess && sess.user) || null;

		if (!state.user) {
			showLock();
			return;
		}
		$("signout-btn").hidden = false;
		$("refresh-btn").hidden = false;
		$("updated-pill").hidden = true;
		showView("skeleton");
		await loadData(false);
	}

	async function loadData(manual) {
		if (state.loading) return;
		state.loading = true;
		if (manual) $("refresh-btn").classList.add("spinning");
		clearError();
		try {
			var res = await state.sb.rpc("stats_overview");
			if (!res.error && res.data) {
				state.overview = normalizeOverview(res.data);
				state.mode = "live";
				state.loadedAt = Date.now();
				$("fallback-banner").hidden = true;
				showView("dashboard");
				renderAll();
				return;
			}

			var err = res.error || { message: "No data returned." };
			if (isNotAllowed(err)) {
				state.overview = null;
				showNotAllowed(false);
				return;
			}

			if (isMissingFunction(err)) {
				var email = String((state.user && state.user.email) || "").toLowerCase();
				if (OWNER_EMAILS.indexOf(email) === -1) {
					state.overview = null;
					showNotAllowed(true);
					return;
				}
				try {
					var fb = await loadFallback();
					state.overview = normalizeOverview(fb);
					state.mode = "fallback";
					state.loadedAt = Date.now();
					$("fallback-banner").hidden = false;
					showView("dashboard");
					renderAll();
				} catch (fe) {
					state.overview = null;
					showError("Could not load basic stats: " + String((fe && fe.message) || "unknown error"));
				}
				return;
			}

			showError(readableError(err));
		} catch (e) {
			showError("Could not reach the stats service. Check your connection and try again.");
		} finally {
			state.loading = false;
			$("refresh-btn").classList.remove("spinning");
		}
	}

	function normalizeArray(v) { return Array.isArray(v) ? v : []; }

	function normalizeOverview(raw) {
		var o = (raw && typeof raw === "object") ? raw : {};
		var v = o.views || {};
		var a = o.accounts || {};
		var p = o.play || {};
		var m = o.messages || {};
		var mi = o.mirrors || {};
		var today = /^\d{4}-\d{2}-\d{2}$/.test(String(o.today || "")) ? String(o.today) : utcDayKey(new Date());

		var daily = normalizeArray(o.daily).filter(function (d) {
			return d && typeof d.day === "string";
		}).map(function (d) {
			return {
				day: d.day,
				views: num(d.views),
				visitors: num(d.visitors),
				active: num(d.active),
				new_accounts: num(d.new_accounts),
				play_seconds: num(d.play_seconds)
			};
		});

		if (!daily.length) {
			daily = lastNDays(30, today).map(function (day) {
				return { day: day, views: 0, visitors: 0, active: 0, new_accounts: 0, play_seconds: 0 };
			});
		}

		return {
			today: today,
			generated_at: typeof o.generated_at === "string" ? o.generated_at : new Date().toISOString(),
			views: {
				today: num(v.today),
				yesterday: num(v.yesterday),
				total: num(v.total),
				visitors_today: num(v.visitors_today),
				visitors_yesterday: num(v.visitors_yesterday),
				visitors_30d: num(v.visitors_30d)
			},
			accounts: {
				total: num(a.total),
				new_today: num(a.new_today),
				new_yesterday: num(a.new_yesterday),
				active_today: num(a.active_today),
				active_yesterday: num(a.active_yesterday),
				online_now: num(a.online_now)
			},
			play: {
				seconds_today: num(p.seconds_today),
				total_seconds: num(p.total_seconds),
				players_today: num(p.players_today)
			},
			messages: {
				today: num(m.today),
				total: num(m.total)
			},
			daily: daily,
			top_games: normalizeArray(o.top_games).filter(function (g) { return g && typeof g === "object"; }).map(function (g) {
				return { clean: String(g.clean == null ? "" : g.clean), seconds: num(g.seconds), players: num(g.players) };
			}),
			top_pages: normalizeArray(o.top_pages).filter(function (pg) { return pg && typeof pg === "object"; }).map(function (pg) {
				return { path: String(pg.path == null ? "/" : pg.path), views: num(pg.views), visitors: num(pg.visitors) };
			}),
			recent_accounts: normalizeArray(o.recent_accounts).filter(function (r) { return r && typeof r === "object"; }).map(function (r) {
				return { username: String(r.username == null ? "" : r.username), created_at: String(r.created_at || "") };
			}),
			mirrors: {
				total: num(mi.total),
				recent: normalizeArray(mi.recent).filter(function (x) { return x && typeof x === "object"; }).map(function (x) {
					return { host: String(x.host == null ? "" : x.host), last_seen: String(x.last_seen || "") };
				})
			}
		};
	}

	/* ------------------------------------------------------------------ */
	/* Fallback mode (stats-schema.sql not installed yet)                  */
	/* ------------------------------------------------------------------ */

	async function fetchAllRows(table, columns, apply) {
		var out = [];
		var page = 1000;
		for (var i = 0; i < 20; i++) {
			var q = state.sb.from(table).select(columns).range(i * page, i * page + page - 1);
			if (apply) q = apply(q);
			var res = await q;
			if (res.error) throw res.error;
			var rows = res.data || [];
			for (var j = 0; j < rows.length; j++) out.push(rows[j]);
			if (rows.length < page) break;
		}
		return out;
	}

	async function countRows(table, apply) {
		var q = state.sb.from(table).select("id", { count: "exact", head: true });
		if (apply) q = apply(q);
		var r = await q;
		if (r.error) throw r.error;
		return Number(r.count || 0);
	}

	async function loadFallback() {
		var now = new Date();
		var today = utcDayKey(now);
		var todayMidnight = today + "T00:00:00.000Z";
		var onlineCutoff = new Date(Date.now() - 90000).toISOString();
		var days = lastNDays(30, today);

		var profiles = await fetchAllRows("profiles", "created_at,last_seen,status,total_playtime", function (q) {
			return q.eq("bot", false).order("created_at", { ascending: true });
		});

		var newByDay = {};
		var activeByDay = {};
		var activeToday = 0, activeYesterday = 0, onlineNow = 0, totalPlay = 0;
		var yKey = days.length > 1 ? days[days.length - 2] : "";
		var nowMs = Date.now();

		for (var i = 0; i < profiles.length; i++) {
			var row = profiles[i] || {};
			var createdKey = String(row.created_at || "").slice(0, 10);
			if (createdKey) newByDay[createdKey] = (newByDay[createdKey] || 0) + 1;
			var seenKey = row.last_seen ? String(row.last_seen).slice(0, 10) : "";
			if (seenKey) {
				activeByDay[seenKey] = (activeByDay[seenKey] || 0) + 1;
				if (seenKey === today) activeToday += 1;
				if (yKey && seenKey === yKey) activeYesterday += 1;
			}
			if (row.last_seen) {
				var seenMs = Date.parse(row.last_seen);
				if (isFinite(seenMs) && nowMs - seenMs <= 90000 && row.status !== "offline") onlineNow += 1;
			}
			totalPlay += num(row.total_playtime);
		}

		var daily = days.map(function (day) {
			return {
				day: day,
				views: 0,
				visitors: 0,
				active: activeByDay[day] || 0,
				new_accounts: newByDay[day] || 0,
				play_seconds: 0
			};
		});

		var messagesTotal = 0, messagesToday = 0;
		try {
			messagesTotal = await countRows("messages");
			messagesToday = await countRows("messages", function (q) { return q.gte("created_at", todayMidnight); });
		} catch (e) { /* keep zeros */ }

		var topGames = [];
		try {
			var pdata = await fetchAllRows("profile_data", "playtime");
			var games = {};
			for (var pi = 0; pi < pdata.length; pi++) {
				var pt = pdata[pi] && pdata[pi].playtime;
				if (!pt || typeof pt !== "object" || Array.isArray(pt)) continue;
				var keys = Object.keys(pt);
				for (var ki = 0; ki < keys.length; ki++) {
					var clean = String(keys[ki] || "").trim();
					var secs = Number(pt[keys[ki]]);
					if (!clean || !isFinite(secs) || secs <= 0) continue;
					if (!games[clean]) games[clean] = { clean: clean, seconds: 0, players: 0 };
					games[clean].seconds += secs;
					games[clean].players += 1;
				}
			}
			topGames = Object.keys(games).map(function (k) { return games[k]; })
				.sort(function (a, b) { return b.seconds - a.seconds; })
				.slice(0, 6)
				.map(function (g) { return { clean: g.clean, seconds: Math.round(g.seconds), players: g.players }; });
		} catch (e) { topGames = []; }

		var recent = [];
		try {
			var rr = await state.sb.from("profiles").select("username,created_at").eq("bot", false).order("created_at", { ascending: false }).limit(5);
			if (!rr.error && Array.isArray(rr.data)) recent = rr.data;
		} catch (e) { recent = []; }

		var mirrors = { total: 0, recent: [] };
		try {
			var mr = await state.sb.from("site_mirrors").select("host,last_seen").order("last_seen", { ascending: false }).limit(6);
			if (!mr.error && Array.isArray(mr.data)) mirrors.recent = mr.data;
			var mc = await state.sb.from("site_mirrors").select("host", { count: "exact", head: true });
			if (!mc.error) mirrors.total = Number(mc.count || 0);
		} catch (e) { /* keep empty */ }

		var todayNew = newByDay[today] || 0;
		var yNew = yKey ? (newByDay[yKey] || 0) : 0;

		return {
			today: today,
			generated_at: new Date().toISOString(),
			views: { today: 0, yesterday: 0, total: 0, visitors_today: 0, visitors_yesterday: 0, visitors_30d: 0 },
			accounts: {
				total: profiles.length,
				new_today: todayNew,
				new_yesterday: yNew,
				active_today: activeToday,
				active_yesterday: activeYesterday,
				online_now: onlineNow
			},
			play: { seconds_today: 0, total_seconds: Math.round(totalPlay), players_today: 0 },
			messages: { today: messagesToday, total: messagesTotal },
			daily: daily,
			top_games: topGames,
			top_pages: [],
			recent_accounts: recent.map(function (r) {
				return { username: String((r && r.username) || ""), created_at: String((r && r.created_at) || "") };
			}),
			mirrors: { total: mirrors.total, recent: mirrors.recent }
		};
	}

	/* ------------------------------------------------------------------ */
	/* Render: hero, cards, lists                                          */
	/* ------------------------------------------------------------------ */

	function renderAll() {
		var o = state.overview;
		if (!o) return;
		if (!state.gameNamesLoaded) {
			state.gameNamesLoaded = true;
			loadGameNames();
		}
		renderHero(o);
		renderCards(o);
		renderGames(o.top_games);
		renderPages(o.top_pages);
		renderNewest(o.recent_accounts);
		renderMirrors(o.mirrors);
		renderChart();
		updateUpdatedText();
	}

	function renderHero(o) {
		setBig("views-today", o.views.today);
		setDelta($("views-delta"), fmtDeltaLabel(o.views.today, o.views.yesterday));
		$("visitors-today-line").textContent = fmtNum(o.views.visitors_today) + (o.views.visitors_today === 1 ? " visitor today" : " visitors today");

		var sumViews = 0;
		for (var i = 0; i < o.daily.length; i++) sumViews += num(o.daily[i].views);
		$("views-30d").textContent = fmtNum(sumViews);
		$("views-30d").title = fmtNum(sumViews) + " views";
		$("visitors-30d").textContent = fmtNum(o.views.visitors_30d);
		$("visitors-30d").title = fmtNum(o.views.visitors_30d) + " visitors";
		$("views-alltime").textContent = fmtNum(o.views.total);
		$("views-alltime").title = fmtNum(o.views.total) + " views";
	}

	function renderCards(o) {
		renderOnlineNow();

		setBig("accounts-total", o.accounts.total);
		var chip = $("accounts-chip");
		if (o.accounts.new_today > 0) {
			chip.textContent = "+" + fmtNum(o.accounts.new_today) + " today";
			chip.className = "chip up";
		} else {
			chip.textContent = "No new today";
			chip.className = "chip flat";
		}

		setBig("active-today", o.accounts.active_today);
		setDelta($("active-delta"), fmtDeltaLabel(o.accounts.active_today, o.accounts.active_yesterday));

		setBig("new-accounts-today", o.accounts.new_today);
		setDelta($("new-accounts-delta"), fmtDeltaLabel(o.accounts.new_today, o.accounts.new_yesterday));

		$("playtime-today").textContent = fmtDuration(o.play.seconds_today);
		$("playtime-today").title = fmtNum(o.play.seconds_today) + " seconds";
		$("playtime-players").textContent = fmtNum(o.play.players_today) + (o.play.players_today === 1 ? " player today" : " players today");

		setBig("messages-today", o.messages.today);
		$("messages-total").textContent = fmtNum(o.messages.total) + " all time";

		setBig("alltime-views", o.views.total);
		$("alltime-playtime").textContent = fmtDuration(o.play.total_seconds);
		$("alltime-playtime").title = fmtNum(o.play.total_seconds) + " seconds";
		setBig("alltime-messages", o.messages.total);

		var mt = $("mirrors-total");
		mt.textContent = fmtNum(o.mirrors.total) + (o.mirrors.total === 1 ? " site" : " sites");
		mt.className = "chip flat";

		var nf = $("newest-footer");
		nf.textContent = o.accounts.new_today > 0 ? "+" + fmtNum(o.accounts.new_today) + " today" : "";

		drawSparkline(o.daily);
	}

	function drawSparkline(daily) {
		var host = $("active-spark");
		if (!host) return;
		host.textContent = "";
		var vals = normalizeArray(daily).map(function (d) { return num(d.active); });
		var w = 76, h = 26, pad = 3;
		var svg = svgEl("svg", { viewBox: "0 0 " + w + " " + h, width: w, height: h, "aria-hidden": "true" });
		if (!vals.length) { host.appendChild(svg); return; }
		var max = Math.max.apply(null, vals);
		var pts = vals.map(function (v, i) {
			var x = pad + (vals.length === 1 ? (w - pad * 2) / 2 : (i / (vals.length - 1)) * (w - pad * 2));
			var y = max > 0 ? h - pad - (v / max) * (h - pad * 2) : h - pad;
			return [x, y];
		});
		var d = pts.map(function (p, i) { return (i ? "L" : "M") + r2(p[0]) + " " + r2(p[1]); }).join(" ");
		svg.appendChild(svgEl("path", {
			d: d,
			fill: "none",
			stroke: max > 0 ? "#4fc3f7" : "rgba(255,255,255,.2)",
			"stroke-width": "1.8",
			"stroke-linecap": "round",
			"stroke-linejoin": "round"
		}));
		if (max > 0) {
			var last = pts[pts.length - 1];
			svg.appendChild(svgEl("circle", { cx: r2(last[0]), cy: r2(last[1]), r: "2.4", fill: "#4fc3f7" }));
		}
		host.appendChild(svg);
	}

	function renderOnlineNow() {
		var n = state.presence.count !== null
			? state.presence.count
			: (state.overview ? state.overview.accounts.online_now : 0);
		setBig("online-now", n);
	}

	function renderGames(list) {
		var ul = $("top-games-list"), empty = $("top-games-empty");
		if (!ul || !empty) return;
		ul.textContent = "";
		list = normalizeArray(list).filter(function (g) { return g && num(g.seconds) > 0; });
		if (!list.length) {
			ul.hidden = true;
			empty.hidden = false;
			return;
		}
		ul.hidden = false;
		empty.hidden = true;
		var max = 0;
		list.forEach(function (g) { max = Math.max(max, num(g.seconds)); });
		list.slice(0, 6).forEach(function (g) {
			var li = document.createElement("li");
			li.className = "rank-row";

			var line = document.createElement("div");
			line.className = "rank-line";

			var name = document.createElement("span");
			name.className = "rank-name";
			name.textContent = gameLabel(g.clean);
			name.title = g.clean;

			var players = num(g.players);
			var sub = document.createElement("em");
			sub.className = "rank-sub";
			sub.textContent = fmtNum(players) + (players === 1 ? " player" : " players");
			name.appendChild(sub);

			var val = document.createElement("span");
			val.className = "rank-val";
			val.textContent = fmtDuration(g.seconds);

			line.appendChild(name);
			line.appendChild(val);

			var bar = document.createElement("div");
			bar.className = "rank-bar";
			var fill = document.createElement("span");
			fill.style.width = Math.max(4, Math.round((num(g.seconds) / (max || 1)) * 100)) + "%";
			bar.appendChild(fill);

			li.appendChild(line);
			li.appendChild(bar);
			ul.appendChild(li);
		});
	}

	function renderPages(list) {
		var ul = $("top-pages-list"), empty = $("top-pages-empty");
		if (!ul || !empty) return;
		ul.textContent = "";
		list = normalizeArray(list).filter(function (p) { return p && num(p.views) > 0; });
		if (!list.length) {
			ul.hidden = true;
			empty.hidden = false;
			return;
		}
		ul.hidden = false;
		empty.hidden = true;
		var max = 0;
		list.forEach(function (p) { max = Math.max(max, num(p.views)); });
		list.slice(0, 5).forEach(function (p) {
			var li = document.createElement("li");
			li.className = "rank-row";

			var line = document.createElement("div");
			line.className = "rank-line";

			var name = document.createElement("span");
			name.className = "rank-name";
			name.textContent = pageLabel(p.path);
			name.title = p.path;

			var visitors = num(p.visitors);
			var sub = document.createElement("em");
			sub.className = "rank-sub";
			sub.textContent = fmtNum(visitors) + (visitors === 1 ? " visitor" : " visitors");
			name.appendChild(sub);

			var views = num(p.views);
			var val = document.createElement("span");
			val.className = "rank-val";
			val.textContent = fmtNum(views) + (views === 1 ? " view" : " views");

			line.appendChild(name);
			line.appendChild(val);

			var bar = document.createElement("div");
			bar.className = "rank-bar";
			var fill = document.createElement("span");
			fill.style.width = Math.max(4, Math.round((views / (max || 1)) * 100)) + "%";
			bar.appendChild(fill);

			li.appendChild(line);
			li.appendChild(bar);
			ul.appendChild(li);
		});
	}

	function renderNewest(list) {
		var ul = $("newest-list"), empty = $("newest-empty");
		if (!ul || !empty) return;
		ul.textContent = "";
		list = normalizeArray(list).filter(function (r) { return r && r.username; });
		if (!list.length) {
			ul.hidden = true;
			empty.hidden = false;
			return;
		}
		ul.hidden = false;
		empty.hidden = true;
		list.slice(0, 5).forEach(function (r) {
			var username = String(r.username || "").slice(0, 40);
			var color = nameColor(username);
			var li = document.createElement("li");
			li.className = "acct-row";

			var av = document.createElement("span");
			av.className = "avatar";
			var initial = (username.replace(/[^a-z0-9]/ig, "").charAt(0) || "?").toUpperCase();
			av.textContent = initial;
			av.style.color = color;
			av.style.backgroundColor = color + "26";

			var name = document.createElement("span");
			name.className = "acct-name";
			name.textContent = username;
			name.title = username;

			var time = document.createElement("span");
			time.className = "acct-time";
			time.textContent = relativeTime(r.created_at);

			li.appendChild(av);
			li.appendChild(name);
			li.appendChild(time);
			ul.appendChild(li);
		});
	}

	function renderMirrors(mirrors) {
		var ul = $("mirrors-list"), empty = $("mirrors-empty");
		if (!ul || !empty) return;
		ul.textContent = "";
		var recent = normalizeArray(mirrors && mirrors.recent).filter(function (m) { return m && m.host; });
		if (!recent.length) {
			ul.hidden = true;
			empty.hidden = false;
			return;
		}
		ul.hidden = false;
		empty.hidden = true;
		recent.slice(0, 6).forEach(function (m) {
			var host = String(m.host || "").slice(0, 120);
			var li = document.createElement("li");
			li.className = "mirror-row";

			var h = document.createElement("span");
			h.className = "mirror-host";
			h.textContent = host;
			h.title = host;

			var t = document.createElement("span");
			t.className = "mirror-time";
			t.textContent = relativeTime(m.last_seen);

			li.appendChild(h);
			li.appendChild(t);
			ul.appendChild(li);
		});
	}

	/* ------------------------------------------------------------------ */
	/* Ribbon chart (30 days, hand-drawn SVG)                              */
	/* ------------------------------------------------------------------ */

	function smoothPath(pts, top, bottom) {
		if (!pts.length) return "";
		if (pts.length === 1) return "M" + r2(pts[0].x) + " " + r2(pts[0].y);
		var d = "M" + r2(pts[0].x) + " " + r2(pts[0].y);
		for (var i = 0; i < pts.length - 1; i++) {
			var p0 = pts[i - 1] || pts[i];
			var p1 = pts[i];
			var p2 = pts[i + 1];
			var p3 = pts[i + 2] || p2;
			var c1x = p1.x + (p2.x - p0.x) / 6;
			var c1y = clamp(p1.y + (p2.y - p0.y) / 6, top, bottom);
			var c2x = p2.x - (p3.x - p1.x) / 6;
			var c2y = clamp(p2.y - (p3.y - p1.y) / 6, top, bottom);
			d += " C" + r2(c1x) + " " + r2(c1y) + " " + r2(c2x) + " " + r2(c2y) + " " + r2(p2.x) + " " + r2(p2.y);
		}
		return d;
	}

	function renderChart() {
		var wrap = $("chart-wrap");
		var host = $("ribbon-chart");
		var o = state.overview;
		if (!wrap || !host || !o) return;

		var w = Math.max(260, Math.floor(wrap.clientWidth || 600));
		var h = Math.max(160, Math.floor(wrap.clientHeight || 220));
		var daily = o.daily;
		var mode = state.ribbonMode;
		var accent = mode === "visitors" ? "#4fc3f7" : "#8ef04a";
		var key = mode === "visitors" ? "visitors" : "views";

		var padL = 6, padR = 6, padT = 14, padB = 26;
		var plotW = Math.max(10, w - padL - padR);
		var plotH = Math.max(10, h - padT - padB);
		var baseY = padT + plotH;

		var values = daily.map(function (d) { return num(d[key]); });
		var max = 0;
		for (var i = 0; i < values.length; i++) if (values[i] > max) max = values[i];

		var pts = daily.map(function (d, idx) {
			var x = padL + (daily.length <= 1 ? plotW / 2 : (idx / (daily.length - 1)) * plotW);
			var y = max > 0 ? padT + plotH - (values[idx] / max) * plotH : baseY;
			return { x: x, y: y, d: d, val: values[idx] };
		});

		host.textContent = "";
		var svg = svgEl("svg", {
			viewBox: "0 0 " + w + " " + h,
			width: w,
			height: h,
			role: "img"
		});

		var peak = pts.reduce(function (best, p) { return (!best || p.val > best.val) ? p : best; }, null);
		var lastPt = pts[pts.length - 1];
		svg.setAttribute("aria-label",
			(mode === "visitors" ? "Visitors" : "Views") + " per day for the last " + daily.length + " days. " +
			(max > 0 && peak ? "Peak " + fmtNum(max) + " on " + shortDay(peak.d.day) + ". " : "") +
			"Today: " + fmtNum(lastPt ? lastPt.val : 0) + "."
		);

		var defs = svgEl("defs");
		var grad = svgEl("linearGradient", { id: "ribbon-grad", x1: "0", y1: "0", x2: "0", y2: "1" });
		grad.appendChild(svgEl("stop", { offset: "0%", "stop-color": accent, "stop-opacity": "0.36" }));
		grad.appendChild(svgEl("stop", { offset: "100%", "stop-color": accent, "stop-opacity": "0" }));
		defs.appendChild(grad);
		svg.appendChild(defs);

		/* Faint horizontal grid lines */
		[0, 0.5, 1].forEach(function (frac) {
			var gy = r2(padT + plotH * frac);
			svg.appendChild(svgEl("line", {
				x1: padL, x2: padL + plotW, y1: gy, y2: gy,
				stroke: "rgba(255,255,255,.065)",
				"stroke-width": "1",
				"stroke-dasharray": frac === 1 ? "0" : "3 5"
			}));
		});

		if (pts.length) {
			var lineD = smoothPath(pts, padT, baseY);
			var areaD = lineD +
				" L" + r2(pts[pts.length - 1].x) + " " + r2(baseY) +
				" L" + r2(pts[0].x) + " " + r2(baseY) + " Z";

			svg.appendChild(svgEl("path", { d: areaD, fill: "url(#ribbon-grad)", stroke: "none" }));
			svg.appendChild(svgEl("path", {
				d: lineD,
				fill: "none",
				stroke: max > 0 ? accent : "rgba(255,255,255,.22)",
				"stroke-width": max > 0 ? "2.5" : "1.5",
				"stroke-linecap": "round",
				"stroke-linejoin": "round",
				"stroke-dasharray": max > 0 ? "" : "4 5"
			}));

			if (max > 0) {
				var end = pts[pts.length - 1];
				svg.appendChild(svgEl("circle", {
					cx: r2(end.x), cy: r2(end.y), r: "4.5",
					fill: accent, stroke: "#0e0e11", "stroke-width": "2.5"
				}));
			}

			/* X-axis day labels */
			var n = pts.length;
			var idxs = [0];
			var step = w < 430 ? 10 : w < 600 ? 7 : 5;
			for (var li = step; li < n - 1; li += step) idxs.push(li);
			if (n > 1) idxs.push(n - 1);
			if (idxs.length > 2 && (pts[n - 1].x - pts[idxs[idxs.length - 2]].x) < 46) {
				idxs.splice(idxs.length - 2, 1);
			}
			idxs.forEach(function (idx, pos) {
				var p = pts[idx];
				var anchor = idx === 0 && n > 1 ? "start" : idx === n - 1 && n > 1 ? "end" : "middle";
				if (pos === 0 && n > 1) anchor = "start";
				var t = svgEl("text", {
					x: r2(p.x),
					y: r2(h - 7),
					"text-anchor": anchor,
					fill: "rgba(255,255,255,.38)",
					"font-size": "11",
					"font-family": "Inter, system-ui, sans-serif"
				});
				t.textContent = shortDay(p.d.day);
				svg.appendChild(t);
			});
		}

		/* Hover helpers */
		var cross = svgEl("line", {
			x1: padL, x2: padL, y1: padT, y2: baseY,
			stroke: "rgba(255,255,255,.24)", "stroke-width": "1", "stroke-dasharray": "3 3"
		});
		cross.style.display = "none";
		svg.appendChild(cross);

		var focus = svgEl("circle", { cx: 0, cy: 0, r: "5.5", fill: accent, stroke: "#0e0e11", "stroke-width": "2.5" });
		focus.style.display = "none";
		svg.appendChild(focus);

		var overlay = svgEl("rect", {
			x: padL, y: 0, width: plotW, height: h, fill: "transparent"
		});
		overlay.style.cursor = "crosshair";
		svg.appendChild(overlay);

		state.chart = { pts: pts, w: w, h: h, padT: padT, baseY: baseY, cross: cross, focus: focus };

		overlay.addEventListener("pointermove", function (ev) { onChartPointer(ev, overlay); });
		overlay.addEventListener("pointerdown", function (ev) { onChartPointer(ev, overlay); });
		overlay.addEventListener("pointerleave", hideChartTip);

		host.appendChild(svg);

		var empty = $("chart-empty");
		if (empty) {
			var isZero = max <= 0;
			empty.hidden = !isZero;
			if (isZero) {
				empty.textContent = state.mode === "fallback"
					? "View tracking is not set up yet"
					: mode === "visitors" ? "No visitors yet" : "No views yet";
			}
		}
		var tip = $("chart-tooltip");
		if (tip) tip.hidden = true;
	}

	function onChartPointer(ev, overlay) {
		var cs = state.chart;
		if (!cs || !cs.pts.length) return;
		var svg = overlay.ownerSVGElement || overlay.parentNode;
		var rect = svg.getBoundingClientRect();
		var x = ev.clientX - rect.left;
		var best = 0;
		var bestD = Infinity;
		for (var i = 0; i < cs.pts.length; i++) {
			var dd = Math.abs(cs.pts[i].x - x);
			if (dd < bestD) { bestD = dd; best = i; }
		}
		showChartTip(best, cs);
	}

	function showChartTip(index, cs) {
		var p = cs.pts[index];
		if (!p) return;
		var tip = $("chart-tooltip");
		if (!tip) return;

		cs.cross.setAttribute("x1", r2(p.x));
		cs.cross.setAttribute("x2", r2(p.x));
		cs.cross.style.display = "";
		cs.focus.setAttribute("cx", r2(p.x));
		cs.focus.setAttribute("cy", r2(p.y));
		cs.focus.style.display = "";

		$("tip-date").textContent = shortDay(p.d.day);
		$("tip-views").textContent = fmtNum(p.d.views);
		$("tip-visitors").textContent = fmtNum(p.d.visitors);
		$("tip-active").textContent = fmtNum(p.d.active);

		tip.hidden = false;
		var tipW = tip.offsetWidth || 160;
		var half = tipW / 2 + 6;
		var left = clamp(p.x, Math.min(half, cs.w / 2), Math.max(cs.w - half, cs.w / 2));
		tip.style.left = r2(left) + "px";
		tip.style.top = r2(p.y) + "px";
		tip.classList.toggle("below", p.y < 112);
	}

	function hideChartTip() {
		var cs = state.chart;
		if (cs) {
			if (cs.cross) cs.cross.style.display = "none";
			if (cs.focus) cs.focus.style.display = "none";
		}
		var tip = $("chart-tooltip");
		if (tip) tip.hidden = true;
	}

	function setRibbonMode(mode) {
		if (mode !== "views" && mode !== "visitors") return;
		state.ribbonMode = mode;
		var buttons = $("series-toggle").querySelectorAll("button[data-series]");
		for (var i = 0; i < buttons.length; i++) {
			var on = buttons[i].getAttribute("data-series") === mode;
			buttons[i].classList.toggle("active", on);
			buttons[i].setAttribute("aria-pressed", on ? "true" : "false");
		}
		hideChartTip();
		renderChart();
	}

	/* ------------------------------------------------------------------ */
	/* Live presence ("Online now")                                        */
	/* ------------------------------------------------------------------ */

	function startPresence() {
		var p = state.presence;
		if (p.started || !state.sb) return;
		p.started = true;
		try {
			var key = "stats-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
			var chan = state.sb.channel("rcdn-online", { config: { presence: { key: key } } });
			p.channel = chan;
			chan.on("presence", { event: "sync" }, function () {
				try {
					var st = chan.presenceState() || {};
					var total = Object.keys(st).length;
					p.count = Math.max(0, total - (p.selfTracked ? 1 : 0));
					renderOnlineNow();
				} catch (e) { /* keep last value */ }
			});
			chan.subscribe(function (status) {
				if (status === "SUBSCRIBED" && document.visibilityState === "visible") trackSelf();
			});
		} catch (e) {
			p.started = false;
		}
	}

	function trackSelf() {
		var p = state.presence;
		if (!p.channel) return;
		p.selfTracked = true;
		try {
			var r = p.channel.track({});
			if (r && typeof r.then === "function") {
				r.then(function (res) {
					if (res && res !== "ok") p.selfTracked = false;
				}, function () { p.selfTracked = false; });
			}
		} catch (e) { p.selfTracked = false; }
	}

	function untrackSelf() {
		var p = state.presence;
		if (!p.channel) return;
		p.selfTracked = false;
		try { p.channel.untrack(); } catch (e) {}
	}

	function disconnectPresence() {
		var p = state.presence;
		if (p.channel) {
			try { state.sb.removeChannel(p.channel); } catch (e) {}
		}
		p.channel = null;
		p.started = false;
		p.selfTracked = false;
		p.count = null;
	}

	/* ------------------------------------------------------------------ */
	/* Timers and UI wiring                                                */
	/* ------------------------------------------------------------------ */

	function updateUpdatedText() {
		var pill = $("updated-pill");
		var txt = $("updated-text");
		if (!pill || !txt) return;
		if (!state.loadedAt || !state.overview) { pill.hidden = true; return; }
		pill.hidden = false;
		var s = Math.floor((Date.now() - state.loadedAt) / 1000);
		if (s < 20) txt.textContent = "Updated just now";
		else if (s < 60) txt.textContent = "Updated " + s + "s ago";
		else txt.textContent = "Updated " + Math.floor(s / 60) + " min ago";
	}

	function onRefresh() {
		if (!state.user) return;
		if (state.overview) loadData(true);
		else init();
	}

	function wireUi() {
		$("google-btn").addEventListener("click", onGoogle);
		$("email-form").addEventListener("submit", function (e) { e.preventDefault(); onSendCode(); });
		$("code-form").addEventListener("submit", function (e) { e.preventDefault(); onVerifyCode(); });
		$("refresh-btn").addEventListener("click", onRefresh);
		$("retry-btn").addEventListener("click", onRefresh);
		$("signout-btn").addEventListener("click", signOut);
		$("switch-account-btn").addEventListener("click", signOut);

		$("series-toggle").addEventListener("click", function (e) {
			var b = e.target && e.target.closest ? e.target.closest("button[data-series]") : null;
			if (!b) return;
			setRibbonMode(b.getAttribute("data-series"));
		});

		var resizeTimer = null;
		function queueChartRedraw() {
			if (resizeTimer) clearTimeout(resizeTimer);
			resizeTimer = setTimeout(function () {
				if (state.overview && document.visibilityState === "visible") {
					hideChartTip();
					renderChart();
				}
			}, 90);
		}
		if (window.ResizeObserver) {
			try {
				var ro = new ResizeObserver(queueChartRedraw);
				ro.observe($("chart-wrap"));
			} catch (e) {
				window.addEventListener("resize", queueChartRedraw);
			}
		} else {
			window.addEventListener("resize", queueChartRedraw);
		}

		document.addEventListener("visibilitychange", function () {
			if (document.visibilityState === "visible") {
				if (state.presence.channel) trackSelf();
				updateUpdatedText();
				if (state.user && state.overview && Date.now() - state.loadedAt >= REFRESH_MS) loadData(false);
			} else {
				untrackSelf();
				hideChartTip();
			}
		});

		window.addEventListener("pagehide", function () {
			disconnectPresence();
		});

		setInterval(updateUpdatedText, 15000);

		setInterval(function () {
			if (document.visibilityState !== "visible") return;
			if (!state.user || !state.overview) return;
			if (Date.now() - state.loadedAt >= REFRESH_MS - 5000) loadData(false);
		}, REFRESH_MS);
	}

	/* ------------------------------------------------------------------ */
	/* Boot                                                                */
	/* ------------------------------------------------------------------ */

	async function boot() {
		if (!window.SUPABASE_URL || !window.SUPABASE_ANON_KEY || !window.supabase || !window.supabase.createClient) {
			showError("Stats need the database connection, but supabase-config.js did not load.");
			return;
		}
		try {
			state.sb = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);
		} catch (e) {
			showError("Could not start the database client.");
			return;
		}
		wireUi();
		await init();
	}

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", boot);
	} else {
		boot();
	}
})();
