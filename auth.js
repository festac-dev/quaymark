// Nav auth slot + login-page error notice. CSP-safe external script.
(function () {
  var params = new URLSearchParams(window.location.search);
  var errBox = document.querySelector("[data-auth-error]");
  if (errBox && params.get("error")) {
    var provider = params.get("provider") === "google" ? "Google" : "GitHub";
    errBox.textContent = params.get("error") === "not_configured"
      ? provider + " sign-in is not switched on yet on this site. The button is real, but the site owner still has to add the " + provider + " app credentials. Nothing was faked and no account was created."
      : provider + " sign-in did not complete. Please try again.";
    errBox.hidden = false;
  }
  var slot = document.querySelector("[data-auth-slot]");
  if (!slot) return;
  fetch("/api/auth/me", { headers: { Accept: "application/json" } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      if (!data.authenticated) return; // keep the Sign in link as rendered
      slot.textContent = "";
      var name = document.createElement("span");
      name.className = "auth-name";
      name.textContent = data.user.name || data.user.email || "Signed in";
      var out = document.createElement("a");
      out.href = "/api/auth/logout";
      out.className = "auth-signout";
      out.textContent = "Sign out";
      slot.appendChild(name);
      slot.appendChild(out);
    })
    .catch(function () { /* keep Sign in link */ });
})();
