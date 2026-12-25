// Landing page, login and registration
(async function () {
  const loginForm = document.getElementById("login-form");
  const registerForm = document.getElementById("register-form");

  function say(form, text, ok) {
    const box = form.querySelector(".form-message");
    box.textContent = text;
    box.classList.toggle("ok", !!ok);
  }

  loginForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!sb) return say(loginForm, "Supabase is not configured yet. See js/supabase.js.");
    const email = loginForm.email.value.trim();
    const password = loginForm.password.value;
    if (!email || !password) return say(loginForm, "Enter your email and password.");
    say(loginForm, "");
    BZ.busy(loginForm.querySelector("button"), "Logging in…", async () => {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) return say(loginForm, BZ.friendlyError(error));
      BZ.afterLogin();
    }).catch((e) => say(loginForm, BZ.friendlyError(e)));
  });

  registerForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!sb) return say(registerForm, "Supabase is not configured yet. See js/supabase.js.");
    const username = registerForm.username.value.trim();
    const email = registerForm.email.value.trim();
    const password = registerForm.password.value;
    if (!/^[A-Za-z0-9_]{3,20}$/.test(username))
      return say(registerForm, "Username must be 3 to 20 letters, numbers or underscores.");
    if (!/^\S+@\S+\.\S+$/.test(email)) return say(registerForm, "Enter a valid email address.");
    if (password.length < 6) return say(registerForm, "Password must be at least 6 characters.");
    say(registerForm, "");

    BZ.busy(registerForm.querySelector("button"), "Creating account…", async () => {
      const free = await BZ.rpc("username_available", { p_username: username });
      if (!free) return say(registerForm, "That username is taken. Pick another one.");

      // The database creates the profile row from this username (see supabase_schema.sql)
      const { data, error } = await sb.auth.signUp({
        email, password,
        options: { data: { username }, emailRedirectTo: new URL("login.html", location.href).href },
      });
      if (error) return say(registerForm, BZ.friendlyError(error));
      if (data.session) return BZ.afterLogin();
      if (data.user && data.user.identities && data.user.identities.length === 0)
        return say(registerForm, "That email already has an account. Try logging in.");
      say(registerForm, "Almost done. Open the link we sent to " + email + ", then log in.", true);
    }).catch((e) => say(registerForm, BZ.friendlyError(e)));
  });

  // Already logged in? Skip the forms.
  if (!sb) return;
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return;
  if (loginForm || registerForm) return BZ.afterLogin();
  document.querySelectorAll("[data-guest]").forEach((n) => (n.hidden = true));
  document.querySelectorAll("[data-member]").forEach((n) => (n.hidden = false));
})();
