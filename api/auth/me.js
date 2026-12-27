const { configured, readSession } = require("./_lib");
module.exports = (req, res) => {
  const user = readSession(req);
  res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify({
    authenticated: Boolean(user),
    user: user ? { provider: user.provider, name: user.name, login: user.login, email: user.email, avatar: user.avatar } : null,
    configured: { github: configured("github"), google: configured("google") },
  }));
};
