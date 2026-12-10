/* accounts.js — the accounts this browser remembers.
 *
 * The login page lists them under the sign-in buttons, so coming back does
 * not mean another email code. A record keeps the Supabase refresh token and
 * a click hands it back to auth.setSession(); a record with no token belongs
 * to an account that never had an email (a guest), so a click just restores
 * its cached profile and the messenger reads the rest from the database.
 *
 * The list lives in localStorage, which the browser keeps per address (per
 * origin). The site's mirrors are different addresses, so each address keeps
 * its own list; page code cannot share it across domains.
 */
(function () {
  "use strict";

  var KEY = "phantom.accounts.v1";
  var SOCIAL = "social.v1";
  var MAX = 8;

  function readAll() {
    try {
      var v = JSON.parse(localStorage.getItem(KEY) || "[]");
      if (!Array.isArray(v)) return [];
      return v.filter(function (a) { return a && a.id; });
    } catch (e) { return []; }
  }

  function writeAll(list) {
    try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX))); } catch (e) {}
  }

  function find(id) {
    var list = readAll();
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].id) === String(id)) return list[i];
    }
    return null;
  }

  /* Add one account, newest first. A later save without a token (the page
     only knows the profile) keeps the tokens the record already had. */
  function save(profile, session) {
    if (!profile || !profile.id) return null;
    var id = String(profile.id);
    var prev = find(id);
    var user = (session && session.user) || null;
    var avatar = profile.avatar || (prev && prev.avatar) || null;
    var avatarPath = profile.avatarPath || profile.avatar_path || (prev && prev.avatarPath) || null;
    var name = String(profile.username || (prev && prev.username) || "");
    var authId = (user && user.id) || profile.authId || (prev && prev.authId) || null;
    var entry = {
      id: id,
      username: name,
      avatar: avatar,
      avatarPath: avatarPath,
      email: (user && user.email) || (prev && prev.email) || null,
      authId: authId,
      accessToken: (session && session.access_token) || (prev && prev.accessToken) || null,
      refreshToken: (session && session.refresh_token) || (prev && prev.refreshToken) || null,
      lastUsed: Date.now(),
      /* Shape used by social.v1, so a guest account can be put back. */
      profile: {
        id: id,
        username: name,
        avatar: avatar,
        avatarPath: avatarPath,
        authId: authId
      }
    };
    var rest = readAll().filter(function (a) { return String(a.id) !== id; });
    rest.unshift(entry);
    writeAll(rest);
    return entry;
  }

  /* Does this session belong to this account? */
  function matches(account, user) {
    if (!account || !user) return false;
    var authId = account.authId || account.profile && account.profile.authId || null;
    return String(user.id) === String(account.id) || (!!authId && String(user.id) === String(authId));
  }

  /* Save with the live session attached. Safe to call anywhere, including
     when the page has no Supabase client or no session yet. A session for a
     different account is never attached to this one. */
  function remember(profile, sb, done) {
    if (!profile || !profile.id) { if (done) done(); return; }
    var finish = function (session) {
      save(profile, session && matches(profile, session.user) ? session : null);
      if (done) done();
    };
    if (!sb || !sb.auth || !sb.auth.getSession) { finish(null); return; }
    try {
      sb.auth.getSession()
        .then(function (r) { finish(r && r.data && r.data.session); })
        .catch(function () { finish(null); });
    } catch (e) { finish(null); }
  }

  function list() {
    return readAll().sort(function (a, b) { return (b.lastUsed || 0) - (a.lastUsed || 0); });
  }

  function remove(id) {
    writeAll(readAll().filter(function (a) { return String(a.id) !== String(id); }));
  }

  /* The account this browser is using now, so the list can mark it. */
  function activeId() {
    try {
      var p = (JSON.parse(localStorage.getItem(SOCIAL) || "null") || {}).profile;
      return p && p.id ? String(p.id) : null;
    } catch (e) { return null; }
  }

  /* Put a guest account's profile back. The rest of its data (friends,
     messages) is read from the database by that profile id. */
  function restore(entry) {
    if (!entry || !entry.profile) return false;
    var store = {};
    try { store = JSON.parse(localStorage.getItem(SOCIAL) || "{}") || {}; } catch (e) { store = {}; }
    store.profile = entry.profile;
    try {
      localStorage.setItem(SOCIAL, JSON.stringify(store));
      return true;
    } catch (e) { return false; }
  }

  /* Answers { ok, mode }:
       session  — the token restored the Supabase session (with user)
       local    — a guest account, its profile is back in place
       email    — no usable token left, the page should ask for a code
       provider — no token and no email, the page should offer Google again  */
  /* One click enters the account. The page already holds its session when the
     browser is on that account, the record's own token is tried next, and a
     record with neither still opens from its cached profile, because the
     profile id is all the database needs to load that person's data. */
  function enter(entry, sb) {
    if (!entry) return Promise.resolve({ ok: false, mode: "none" });
    var auth = (sb && sb.auth) || null;
    var here = (auth && auth.getSession)
      ? Promise.resolve(auth.getSession()).catch(function () { return null; })
      : Promise.resolve(null);
    return here.then(function (r) {
      var session = r && r.data && r.data.session;
      if (session && session.user && matches(entry, session.user)) {
        save(entry.profile, session);
        return { ok: true, mode: "session", user: session.user };
      }
      return useToken(entry, auth);
    });
  }

  function useToken(entry, auth) {
    if (!entry.refreshToken || !auth || !auth.setSession) {
      return Promise.resolve(fallback(entry));
    }
    return Promise.resolve(
      auth.setSession({ access_token: entry.accessToken || "", refresh_token: entry.refreshToken })
    ).then(function (r) {
      var session = r && !r.error && r.data && r.data.session;
      if (session && session.user) {
        save(entry.profile, session);
        return { ok: true, mode: "session", user: session.user };
      }
      return fallback(entry);
    }).catch(function () { return fallback(entry); });
  }

  function fallback(entry) {
    if (restore(entry)) return { ok: true, mode: "local" };
    if (entry.email) return { ok: false, mode: "email", email: entry.email };
    return { ok: false, mode: "none" };
  }

  window.PhantomAccounts = {
    list: list,
    save: save,
    remember: remember,
    enter: enter,
    remove: remove,
    activeId: activeId,
    restore: restore
  };
})();
