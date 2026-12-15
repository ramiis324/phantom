/* Relay failover for the site loader.
   Every proxied page reaches the internet through one Wisp relay, and the
   transport is handed a URL before it connects: libcurl.js only checks that
   the address looks right, so a relay that is down, blocked or simply stuck
   was accepted, the page sat at its loading bar and nothing ever moved on.
   This keeps a list of relays instead of one, proves each one carries a real
   request before it is used, and hands the caller the first that does.
   The list is not a claim about the network: ?wisp= still overrides it, a
   relay that failed sits out an hour, and the last one that worked is tried
   first on the next load.

   To run your own backup, deploy wisp-relay/worker.js as a Cloudflare Worker
   (it reads the token from the first path segment) and put its address in
   BACKUPS here, e.g. "wss://my-relay.account.workers.dev/mytoken/". */
(function () {
    "use strict";

    /* Kept first because it is the relay this build measured fastest. */
    var PRIMARY = "wss://definitelyscience.com/wisp/";

    /* Public relays, each one checked from this machine on 2026-12-04 by
       completing the Wisp handshake and opening a CONNECT. They come and go,
       which is the whole reason there are this many of them. */
    var BACKUPS = [
        "wss://lichology.com/wisp/",
        "wss://wisp.anjomous.workers.dev/",
        "wss://tinf0il.site/wisp/",
        "wss://mages.io/wisp/",
        "wss://holywisp.fracit.al/",
        "wss://daydreamx.pro/wisp/",
        "wss://invisiproxy.com/wisp/",
        "wss://gointospace.app/wisp/",
        "wss://fern.best/wisp/",
        "wss://truffled.lol/wisp/",
        "wss://us-east.wisp.q13x.com/",
        "wss://wisp.webmc.xyz/",
        "wss://bare-server.fly.dev/wisp/",
        "wss://wisp.freewisp.org/",
        "wss://rvpn.opik.net/wisp/",
        "wss://anura.pro/wisp/",
        "wss://civil.quartinal.me/wisp/",
        "wss://wisp.mercurywork.shop/",
        "wss://fra-wisp-node.sparkpowered.org/",
        "wss://aetheris.win/wisp/",
        "wss://orbitweb.org/campus/"
    ];

    var OVERRIDE_KEY = "phantom.wisp";
    var GOOD_KEY = "phantom.wisp.good";
    var DEAD_KEY = "phantom.wisp.dead";

    /* A relay that just failed is not asked again this session-ish, but the
       hour is short enough that a network change does not lock it out. */
    var DEAD_MS = 60 * 60 * 1000;
    /* A relay can pass the general probe and still fail one site: a relay on
       Cloudflare Workers cannot finish a TLS handshake to a site behind
       Cloudflare. That is kept per site, so the relay stays usable for every
       other site. */
    var TARGET_DEAD = {};
    var PROBE_MS = 4500;
    var VERIFY_MS = 9000;
    /* Tiny, cacheable, and answered by nearly every network: a relay that
       cannot carry this cannot carry a site either. */
    var VERIFY_URL = "https://www.gstatic.com/generate_204";

    function readRaw(key) {
        try { return localStorage.getItem(key); } catch (e) { return null; }
    }
    function writeRaw(key, value) {
        try {
            if (value === null) localStorage.removeItem(key);
            else localStorage.setItem(key, value);
        } catch (e) {}
    }

    /* The client rejects a relay address that does not end in a slash. */
    function clean(url) {
        var s = String(url || "").trim();
        if (!/^wss?:\/\//.test(s)) return null;
        return s.replace(/\/?$/, "/");
    }

    /* A relay of your own sends a proxied page out from its own address
       instead of the public relay everyone on this build shares. That shared
       address is why a site like TikTok reads a first sign-in as "maximum
       attempts reached": the limit counts everyone else's tries from the same
       place. Pass ?wisp= once and it is kept for later loads on this browser;
       ?wisp=default goes back to the public one. */
    function override() {
        var picked = null;
        try {
            var asked = new URL(location.href).searchParams.get("wisp");
            if (asked) {
                if (asked === "default") writeRaw(OVERRIDE_KEY, null);
                else if (/^wss?:\/\//.test(asked)) writeRaw(OVERRIDE_KEY, clean(asked));
            }
            picked = readRaw(OVERRIDE_KEY);
        } catch (e) {}
        return clean(picked);
    }

    function deadMap() {
        try {
            var map = JSON.parse(readRaw(DEAD_KEY) || "{}");
            return map && typeof map === "object" ? map : {};
        } catch (e) { return {}; }
    }
    function isDead(url) {
        var until = deadMap()[url];
        return typeof until === "number" && until > Date.now();
    }
    function markDead(url) {
        var map = deadMap();
        map[url] = Date.now() + DEAD_MS;
        writeRaw(DEAD_KEY, JSON.stringify(map));
    }
    function markAlive(url) {
        var map = deadMap();
        if (map[url]) {
            delete map[url];
            writeRaw(DEAD_KEY, JSON.stringify(map));
        }
        writeRaw(GOOD_KEY, url);
    }
    function targetIsDead(target, url) {
        var until = TARGET_DEAD[target + " " + url];
        return typeof until === "number" && until > Date.now();
    }
    function markTargetDead(target, url) {
        TARGET_DEAD[target + " " + url] = Date.now() + DEAD_MS;
    }

    /* Order is preference: a relay picked for this site, then a chosen relay,
       then the one that last worked, then the fastest public one, then the
       rest. A site relay is passed in, not stored: a site that counts one
       sign-in per address needs its own address without moving every other
       site off the shared one. */
    function candidates(first) {
        var out = [];
        function add(url) {
            var u = clean(url);
            if (u && out.indexOf(u) === -1) out.push(u);
        }
        add(first);
        add(override());
        add(readRaw(GOOD_KEY));
        add(PRIMARY);
        for (var i = 0; i < BACKUPS.length; i++) add(BACKUPS[i]);
        return out;
    }

    /* Wisp packets are [type][stream id][payload]; a CONNECT is type 1 and
       carries the stream type, the port and the host, little-endian. */
    function connectPacket(id, host, port) {
        var name = new TextEncoder().encode(host);
        var buf = new Uint8Array(5 + 3 + name.length);
        buf[0] = 1;
        new DataView(buf.buffer).setUint32(1, id, true);
        buf[5] = 1; // tcp
        new DataView(buf.buffer).setUint16(6, port, true);
        buf.set(name, 8);
        return buf;
    }

    /* Reachability, not content: the relay has to answer the handshake and
       take a CONNECT. One that opens a socket and then says nothing would
       stall every request behind it, so silence counts as down. */
    function probe(url, ms) {
        return new Promise(function (resolve) {
            var ws = null;
            var settled = false;
            var timer = setTimeout(function () { finish(false); }, ms || PROBE_MS);
            function finish(ok) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                try { if (ws) ws.close(); } catch (e) {}
                resolve(ok);
            }
            try { ws = new WebSocket(url); } catch (e) { return finish(false); }
            ws.binaryType = "arraybuffer";
            ws.onopen = function () {
                try { ws.send(connectPacket(1, "example.com", 80)); } catch (e) { finish(false); }
            };
            ws.onmessage = function () { finish(true); };
            ws.onerror = function () { finish(false); };
            ws.onclose = function () { finish(false); };
        });
    }

    /* The handshake says the relay is there; this says it actually carries
       traffic. libcurl's init() only loads its wasm and stores the address,
       so without this a dead relay still looks like a good choice. */
    function verify(transport, target) {
        var ctl = typeof AbortController === "function" ? new AbortController() : null;
        var timer = null;
        var url = target || VERIFY_URL;
        var timeout = new Promise(function (resolve) {
            timer = setTimeout(function () { resolve(false); }, VERIFY_MS);
        });
        var request = new Promise(function (resolve) {
            try {
                resolve(Promise.resolve(
                    transport.request(new URL(url), "GET", null, [], ctl ? ctl.signal : undefined)
                ));
            } catch (e) { resolve(Promise.reject(e)); }
        }).then(function () { return true; }, function () { return false; });
        return Promise.race([request, timeout]).then(function (ok) {
            clearTimeout(timer);
            if (!ok && ctl) { try { ctl.abort(); } catch (e) {} }
            return ok;
        });
    }

    /* makeTransport(url) must return a transport with init(), the same object
       the loader would have built for a single relay. The result says whether
       the relay also carried a request (verified) or only answered. */
    function attempt(makeTransport, url, target) {
        var transport;
        try { transport = makeTransport(url); } catch (e) { return Promise.resolve(null); }
        return Promise.resolve()
            .then(function () { return transport.init(); })
            .then(function () {
                return verify(transport, target).then(function (ok) {
                    return { transport: transport, url: url, verified: !!ok };
                });
            })
            .then(null, function () { return null; });
    }

    /* Walks the list once, then a second time over the relays that failed
       earlier (a network change can bring one back within the hour). A relay
       that answers the handshake but carries nothing is kept only as a last
       resort: on a network where the verification request itself is blocked,
       that is still better than refusing every relay. Resolves null only when
       nothing answered, which is the caller's cue to fall back to its own copy
       of the site. */
    function connect(makeTransport, opts) {
        opts = opts || {};
        var skip = opts.skip || [];
        var first = clean(opts.first);
        var onTry = opts.onTry;
        var target = opts.verifyUrl ? String(opts.verifyUrl) : null;
        var half = null;

        function urls(ignoreDead) {
            return candidates(first).filter(function (url) {
                if (skip.indexOf(url) !== -1) return false;
                if (target && targetIsDead(target, url)) return false;
                return ignoreDead ? true : !isDead(url);
            });
        }

        function walk(list) {
            var index = 0;
            function next() {
                if (index >= list.length) return Promise.resolve(null);
                var url = list[index++];
                if (onTry) { try { onTry(url, index, list.length); } catch (e) {} }
                return probe(url, PROBE_MS).then(function (up) {
                    if (!up) { markDead(url); return next(); }
                    return attempt(makeTransport, url, target).then(function (found) {
                        if (!found) { markDead(url); return next(); }
                        if (found.verified) {
                            /* A site's own relay wins for that site only, so it
                               does not become the "last good" relay that every
                               other site then tries first. */
                            if (url !== first) markAlive(url);
                            return found;
                        }
                        if (target) markTargetDead(target, url);
                        else markDead(url);
                        if (!half) half = found;
                        return next();
                    });
                });
            }
            return next();
        }

        return walk(urls(false))
            .then(function (found) { return found || walk(urls(true)); })
            .then(function (found) { return found || half; })
            .catch(function () { return half; });
    }

    /* Scramjet swaps the transport at runtime, so a relay that dies with the
       page already open does not have to mean a reload: hand the controller a
       working one and the next request goes through it. */
    function failover(controller, makeTransport, opts) {
        opts = opts || {};
        return connect(makeTransport, opts).then(function (found) {
            if (!found) return null;
            if (controller && typeof controller.setTransport === "function") {
                controller.setTransport(found.transport);
            }
            return found;
        });
    }

    /* Requests that fail in a row mean the relay is gone or wedged, which is
       what "the site stopped" looks like from inside. One success clears the
       count so only a run of failures asks for a new relay. */
    function watch(transport, onStall) {
        if (!transport || transport.__phantomFailover) return transport;
        transport.__phantomFailover = true;
        var request = transport.request.bind(transport);
        var failures = 0;
        var first = 0;
        var fired = false;
        transport.request = function () {
            return request.apply(null, arguments).then(function (result) {
                failures = 0;
                first = 0;
                fired = false;
                return result;
            }, function (err) {
                var now = Date.now();
                if (!first || now - first > 20000) { first = now; failures = 0; }
                failures++;
                if (!fired && failures >= 5) {
                    fired = true;
                    try { onStall(err); } catch (e) {}
                }
                throw err;
            });
        };
        return transport;
    }

    window.PhantomWisp = {
        primary: PRIMARY,
        backups: BACKUPS.slice(),
        candidates: candidates,
        override: override,
        probe: probe,
        connect: connect,
        failover: failover,
        watch: watch,
        markDead: markDead,
        markAlive: markAlive,
        isDead: isDead
    };
})();
