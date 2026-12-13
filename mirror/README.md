# Single-file loader (mirror hosts)

The mirror hosts (`phantom.gt.tc`, `phantom.fwh.is`, `phantom.66ghz.com`,
`phantom.nfy.fyi`) no longer need the whole site uploaded to each of them.
Each one holds **one file** — `index.html`, a copy of `mirror/index.html` — and
that file fetches the requested page from the frontend repo every time.

## One-time setup per host

1. Push this folder to the frontend repo (for example
   `https://github.com/<owner>/<repo>`, branch `main`).
2. Nothing to change: `BASES` near the top of `mirror/index.html` already lists
   the repo's own Pages copy first. If you forked the site, set `REPO` to your
   copy's base (`https://<owner>.github.io/<repo>/`).
3. Upload **`mirror/index.html`** to the host as `index.html`.
4. Upload **`.htaccess`** (already in this repo). Its *single-file loader* block
   sends every page the host does not hold to `index.html`; real files still
   take precedence, so an existing upload keeps working until it is removed.
5. Upload **`probe.png`** (4 KB, 256x256, from the repo root) beside
   `index.html`. It is the only file the Sites tab can use to tell this host
   from a network block page: the loader answers every path with HTML, and an
   HTML reply cannot be checked. Without it the tab has nothing to verify and
   the host reads as blocked.

After that, nothing is uploaded to the hosts again — push to the repo and every
mirror serves the new code.

## Where the pages come from (the backup copies)

`github.io` is blocked on some school and office networks while the mirror host
is not, so the loader does not trust one copy. `BASES` lists every copy of the
site, best first, and each request asks them in order until one answers the
page; whichever answers is used for every resource URL in that page.

| Base | What it is |
| --- | --- |
| `https://ramiis324.github.io/phantom/` | the repo's Pages copy |
| `https://phantom.runger324.workers.dev/` | a full copy on Cloudflare Pages |
| `https://phantom-fr27.netlify.app/` | a full copy on Netlify |
| `https://raw.githack.com/ramiis324/phantom/main/` | the GitHub repo served through githack |
| `https://cdn.statically.io/gh/ramiis324/phantom/main/` | the GitHub repo served through statically |
| `https://cdn.jsdelivr.net/gh/ramiis324/phantom@main/` | the same branch through jsDelivr (caches up to ~12h, so it is last) |

The two full copies are deployed from this same repo, so a push updates them
with the rest. Cloudflare answers `/index.html` with a redirect to `/`, which
the fetch follows, so no path special case is needed.

Each copy gives up after `TIMEOUT_MS` (8 s) and the next one is asked. A blocked
host often drops the request instead of refusing it, and a dropped request never
fails on its own.

**Every base must send `Access-Control-Allow-Origin`.** The loader lives on the
mirror's domain and fetches the page from the base, so the request is
cross-origin. GitHub Pages sends `*` by itself; Netlify and Cloudflare Pages do
not. The `_headers` file in the repo root adds it on those two, and both read
that file at deploy time. Without it the fetch fails and the loader treats a
good copy as blocked.

Those CDN copies keep the *pages* working. They cannot host the site viewer:
Scramjet needs a service worker, and a worker can only come from the origin the
page itself was served from. For that, the site needs a second full copy in git
(below).

`?repo=<base>` pins one copy for a visit, which is how a new base is tested
before it is added to the list.

## A second full copy on GitLab Pages

`.gitlab-ci.yml` in this repo publishes the whole site to GitLab Pages, so a
network that blocks GitHub still reaches a full, same-origin copy:

1. GitLab → **New project → Import project → Repository by URL** →
   `https://github.com/ramiis324/phantom.git`. Pages only serves public
   projects, so the imported copy has to be public.
2. The included `.gitlab-ci.yml` runs on `main` and publishes the tracked files;
   no pipeline editing needed. Wait for it to pass under **Build → Pipelines**.
3. GitLab serves it at `https://<namespace>.gitlab.io/phantom/` — the same
   `/<project>/` shape as Pages, so every relative URL works unchanged.
4. Add that address to `BASES` in `mirror/index.html` and to `SITE_REPOS` in
   `siteloader.html`, then push.

## Why the pages stay on the mirror's domain

The loader writes the fetched page into its own document, so the address bar
keeps the mirror's domain. That matters:

- `localStorage` is per domain. Local accounts, bookmarks and playtime stay on
  the domain the player is on, so **no existing data moves or is lost**.
- Cookies, the Supabase redirect URL and the `#phantom-sso` handoff keep
  working, because the origin never changes.
- Resource URLs (`<script>`, `<link>`, images) are rewritten to the repo, while
  `<a href>` and script redirects stay relative — so the next page comes back
  through this loader and is served here too.

## Adding or removing a mirror

Edit `sites.json` in the repo and push. The Sites tab reads it on every open and
probes each host, so the list is never a hardcoded claim about the network. The
four hosts currently in the file are also the loader's built-in fallback, used
when `sites.json` cannot be fetched.

## Testing locally

Serve the repo on one port (the loader's "repo"), then a folder holding only the
loader on another, mapping every unknown path to it:

```
node .freebuff/preview-server.js 5510
node .freebuff/loader-test-server.js 5511
```

Open `http://127.0.0.1:5511/` and `http://127.0.0.1:5511/login.html`.
