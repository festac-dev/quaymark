# Quaymark — GitHub + Google sign-in

Live buttons on /login.html (nav "Sign in"). Real OAuth, env-gated:
until the env vars below are set in the Vercel project, the buttons
redirect to /login.html?error=not_configured — no fake login.

## Env vars (Vercel project > Settings > Environment Variables, Production)
- GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET
- GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET
- SESSION_SECRET (long random string; signs the session cookie)
- AUTH_CANONICAL_ORIGIN=https://quaymark.eyechainlabs.cv (recommended: sign-in
  started on quaymark.vercel.app hops to the canonical domain first, since
  GitHub allows one callback URL. Google may also register
  https://quaymark.vercel.app/api/auth/callback/google.)

## Callback URLs to register
- GitHub OAuth App (github.com/settings/developers > New OAuth App):
  Homepage https://quaymark.eyechainlabs.cv/
  Authorization callback URL: https://quaymark.eyechainlabs.cv/api/auth/callback/github
  (GitHub allows ONE callback per app — create a separate app per site.)
- Google (console.cloud.google.com > APIs & Services > Credentials >
  OAuth client ID > Web application):
  Authorized redirect URI: https://quaymark.eyechainlabs.cv/api/auth/callback/google
  Authorized JavaScript origin: https://quaymark.eyechainlabs.cv

Scopes: GitHub read:user user:email; Google openid email profile.
Session: HttpOnly Secure SameSite=Lax HMAC-signed cookie, 7 days.
Endpoints: /api/auth/github, /api/auth/google,
/api/auth/callback/{github,google}, /api/auth/me, /api/auth/logout.
After setting env vars, redeploy (env changes need a new deployment).
