// Shared OAuth helpers. No dependencies; Node >=18 (global fetch).
// Env-gated: without client id/secret + SESSION_SECRET the start routes
// redirect to /login.html?error=not_configured instead of faking a login.
const crypto = require("crypto");

const PROVIDERS = {
  github: {
    id: () => process.env.GITHUB_CLIENT_ID,
    secret: () => process.env.GITHUB_CLIENT_SECRET,
    authorize: "https://github.com/login/oauth/authorize",
    scope: "read:user user:email",
  },
  google: {
    id: () => process.env.GOOGLE_CLIENT_ID,
    secret: () => process.env.GOOGLE_CLIENT_SECRET,
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    scope: "openid email profile",
  },
};

function configured(provider) {
  const p = PROVIDERS[provider];
  return Boolean(p && p.id() && p.secret() && process.env.SESSION_SECRET);
}

function origin(req) {
  // Optional: pin OAuth to one canonical domain (GitHub allows a single
  // callback URL per app, so multi-domain sites need this).
  if (process.env.AUTH_CANONICAL_ORIGIN) return process.env.AUTH_CANONICAL_ORIGIN.replace(/\/$/, "");
  const proto = (req.headers["x-forwarded-proto"] || "https").split(",")[0].trim();
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  return proto + "://" + host;
}

function redirect(res, location, cookies) {
  const headers = { Location: location, "Cache-Control": "no-store" };
  if (cookies && cookies.length) headers["Set-Cookie"] = cookies;
  res.writeHead(302, headers);
  res.end();
}

function cookie(name, value, maxAge) {
  return name + "=" + value + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + maxAge;
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function b64url(buf) {
  return Buffer.from(buf).toString("base64url");
}

function signSession(user) {
  const payload = b64url(JSON.stringify({ ...user, exp: Math.floor(Date.now() / 1000) + 7 * 24 * 3600 }));
  const sig = crypto.createHmac("sha256", process.env.SESSION_SECRET).update(payload).digest("base64url");
  return payload + "." + sig;
}

function readSession(req) {
  if (!process.env.SESSION_SECRET) return null;
  const raw = parseCookies(req).auth_session;
  if (!raw) return null;
  const [payload, sig] = raw.split(".");
  if (!payload || !sig) return null;
  const expected = crypto.createHmac("sha256", process.env.SESSION_SECRET).update(payload).digest("base64url");
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const user = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!user.exp || user.exp < Math.floor(Date.now() / 1000)) return null;
    return user;
  } catch { return null; }
}

function start(provider) {
  return (req, res) => {
    if (!configured(provider)) {
      return redirect(res, "/login.html?error=not_configured&provider=" + provider);
    }
    if (process.env.AUTH_CANONICAL_ORIGIN) {
      const canonicalHost = new URL(process.env.AUTH_CANONICAL_ORIGIN).host;
      const reqHost = req.headers["x-forwarded-host"] || req.headers.host;
      if (reqHost !== canonicalHost) {
        return redirect(res, origin(req) + "/api/auth/" + provider);
      }
    }
    const state = crypto.randomBytes(24).toString("base64url");
    const params = new URLSearchParams({
      client_id: PROVIDERS[provider].id(),
      redirect_uri: origin(req) + "/api/auth/callback/" + provider,
      scope: PROVIDERS[provider].scope,
      state,
      response_type: "code",
    });
    if (provider === "google") params.set("access_type", "online");
    redirect(res, PROVIDERS[provider].authorize + "?" + params.toString(),
      [cookie("auth_state_" + provider, state, 600)]);
  };
}

async function exchange(provider, req, code) {
  const redirectUri = origin(req) + "/api/auth/callback/" + provider;
  if (provider === "github") {
    const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_id: PROVIDERS.github.id(),
        client_secret: PROVIDERS.github.secret(),
        code, redirect_uri: redirectUri,
      }),
    });
    const token = await tokenRes.json();
    if (!token.access_token) throw new Error("github token exchange failed");
    const headers = {
      Authorization: "Bearer " + token.access_token,
      Accept: "application/vnd.github+json",
      "User-Agent": "oauth-login",
    };
    const profile = await (await fetch("https://api.github.com/user", { headers })).json();
    let email = profile.email || null;
    if (!email) {
      const emails = await (await fetch("https://api.github.com/user/emails", { headers })).json();
      const primary = Array.isArray(emails) && emails.find((e) => e.primary && e.verified);
      if (primary) email = primary.email;
    }
    return {
      provider, sub: String(profile.id),
      name: profile.name || profile.login, login: profile.login,
      email, avatar: profile.avatar_url || null,
    };
  }
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: PROVIDERS.google.id(),
      client_secret: PROVIDERS.google.secret(),
      code, redirect_uri: redirectUri, grant_type: "authorization_code",
    }),
  });
  const token = await tokenRes.json();
  if (!token.access_token) throw new Error("google token exchange failed");
  const profile = await (await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: "Bearer " + token.access_token },
  })).json();
  return {
    provider, sub: String(profile.sub),
    name: profile.name || profile.email, login: null,
    email: profile.email || null, avatar: profile.picture || null,
  };
}

function callback(provider) {
  return async (req, res) => {
    const clearState = cookie("auth_state_" + provider, "", 0);
    try {
      if (!configured(provider)) {
        return redirect(res, "/login.html?error=not_configured&provider=" + provider, [clearState]);
      }
      const url = new URL(req.url, origin(req));
      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");
      const expected = parseCookies(req)["auth_state_" + provider];
      if (!code || !state || !expected || state !== expected) {
        return redirect(res, "/login.html?error=oauth_failed&provider=" + provider, [clearState]);
      }
      const user = await exchange(provider, req, code);
      redirect(res, "/?signed_in=" + provider,
        [cookie("auth_session", signSession(user), 7 * 24 * 3600), clearState]);
    } catch {
      redirect(res, "/login.html?error=oauth_failed&provider=" + provider, [clearState]);
    }
  };
}

module.exports = { PROVIDERS, configured, redirect, cookie, readSession, start, callback };
