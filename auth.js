// Shared auth header for pesnarka.mk. Load in <head> (NOT deferred) so
// window.authReady is defined before any page's end-of-body script runs.
// window.authReady resolves to {id,name,avatar_url} for a signed-in user, else null.
// Populates #authbox automatically if that element exists.
(function () {
  function esc(t) {
    return String(t).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }

  window.authReady = fetch("/api/me", { cache: "no-store" })
    .then(function (r) { return r.json(); })
    .then(function (d) { return d.user || null; })
    .catch(function () { return null; });

  function render(user) {
    var box = document.getElementById("authbox");
    if (!box) return;
    if (!user) {
      box.innerHTML = '<a class="auth-link" href="/api/auth/login">Најави се / Sign in</a>';
      return;
    }
    var avatar = user.avatar_url
      ? '<img class="auth-avatar" src="' + esc(user.avatar_url) + '" alt="" referrerpolicy="no-referrer">'
      : '<span class="auth-avatar auth-avatar--blank">' + esc((user.name || "?").slice(0, 1)) + "</span>";
    box.innerHTML =
      (user.is_admin ? '<a class="auth-link" href="admin.html">Admin</a>' : "") +
      '<a class="auth-me" href="profile.html?id=' + encodeURIComponent(user.id) + '">' +
      avatar + '<span class="auth-name">' + esc(user.name) + "</span></a>" +
      '<button type="button" class="auth-out" id="authLogout">Одјави се</button>';
    var btn = document.getElementById("authLogout");
    if (btn) btn.addEventListener("click", function () {
      fetch("/api/auth/logout", { method: "POST" }).then(function () { location.reload(); });
    });
  }

  var style = document.createElement("style");
  style.textContent =
    "#authbox{display:inline-flex;align-items:center;gap:8px;vertical-align:middle}" +
    "#authbox .auth-link{color:var(--accent,#c4332b);font-weight:600;text-decoration:none}" +
    "#authbox .auth-link:hover{text-decoration:underline}" +
    "#authbox .auth-me{display:inline-flex;align-items:center;gap:6px;color:inherit;text-decoration:none}" +
    "#authbox .auth-me:hover .auth-name{text-decoration:underline}" +
    "#authbox .auth-avatar{width:22px;height:22px;border-radius:50%;object-fit:cover;display:inline-flex;align-items:center;justify-content:center}" +
    "#authbox .auth-avatar--blank{background:var(--accent,#c4332b);color:#fff;font-size:12px;font-weight:700}" +
    "#authbox .auth-name{font-weight:600;font-size:13px}" +
    "#authbox .auth-out{background:transparent;border:1px solid var(--line,#e7e3da);color:var(--muted,#7a8395);" +
    "font:inherit;font-size:12px;padding:3px 8px;border-radius:7px;cursor:pointer}" +
    "#authbox .auth-out:hover{border-color:var(--accent,#c4332b);color:var(--accent,#c4332b)}";
  (document.head || document.documentElement).appendChild(style);

  window.authReady.then(render);
})();
