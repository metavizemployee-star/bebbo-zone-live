// ============================================================
//  1. PASTE YOUR SUPABASE DETAILS HERE
//     Supabase > Project Settings > API Keys (and Data API for the URL)
//     Use the "publishable" key or the "anon public" key.
//     NEVER paste the secret / service_role key here.
// ============================================================
const SUPABASE_URL = "https://qkrqlixolemfzyqeysdl.supabase.co";            // https://xxxxxxxx.supabase.co
const SUPABASE_ANON_KEY = "sb_publishable_SlyE-yK6EO_eqaJg-XZZYw_Q1MM_hyX";  // sb_publishable_... or eyJ...


// ============================================================
//  2. Shared helpers used by every page (no need to edit)
// ============================================================
const BZ = (window.BZ = {});

// Builds an element. Text is always added as text, never as HTML,
// so a username or message can never inject code into the page.
BZ.el = function (tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
};

// Small pop-up notification. type: "ok" | "info" | "error"
BZ.toast = function (text, type = "ok", ms = 2600) {
  let box = document.getElementById("toasts");
  if (!box) {
    box = BZ.el("div", { id: "toasts", role: "status", "aria-live": "polite" });
    document.body.append(box);
  }
  while (box.children.length > 3) box.firstChild.remove();
  const mark = { ok: "✓", info: "•", error: "!" }[type];
  const toast = BZ.el("div", { class: `toast ${type}` }, BZ.el("b", {}, mark), text);
  box.append(toast);
  setTimeout(() => {
    toast.classList.add("out");
    setTimeout(() => toast.remove(), 250);
  }, type === "error" ? 4500 : ms);
};

// Shows a loading label on a button while work is running
BZ.busy = async function (button, label, work) {
  if (button.disabled) return;
  const original = button.textContent;
  button.disabled = true;
  button.classList.add("is-busy");
  button.textContent = label;
  try {
    return await work();
  } finally {
    button.disabled = false;
    button.classList.remove("is-busy");
    button.textContent = original;
  }
};

BZ.friendlyError = function (error) {
  const text = (error && error.message) || String(error);
  if (/failed to fetch|networkerror|load failed/i.test(text)) return "Can't reach the server. Check your internet connection.";
  if (/invalid login credentials/i.test(text)) return "Wrong email or password.";
  if (/email not confirmed/i.test(text)) return "Confirm your email first. Check your inbox for the link.";
  if (/already registered/i.test(text)) return "That email already has an account. Try logging in.";
  if (/database error saving new user/i.test(text)) return "That username was just taken. Pick another one.";
  if (/not authorized/i.test(text) && /email/i.test(text)) return "Supabase can't email this address. The site owner should switch off Confirm email (see README step 3).";
  if (/rate limit/i.test(text)) return "Too many attempts. Wait a while, then try again.";
  if (/row-level security/i.test(text)) return "You are not in this room any more.";
  if (/schema cache|does not exist/i.test(text)) return "Database is not set up. Run supabase_schema.sql in Supabase first.";
  return text;
};

BZ.configured = /^https?:\/\//.test(SUPABASE_URL) && !SUPABASE_ANON_KEY.startsWith("PASTE_");

if (!BZ.configured) {
  document.body.prepend(BZ.el("div", { class: "setup-banner" },
    "Setup needed: open js/supabase.js and paste your Supabase URL and anon key."));
} else if (!window.supabase) {
  document.body.prepend(BZ.el("div", { class: "setup-banner" },
    "The Supabase library did not load. Check your internet connection and refresh."));
}

const sb = BZ.configured && window.supabase
  ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { realtime: { params: { eventsPerSecond: 40 } } })
  : null;

// Calls a database function and throws a readable error if it is refused
BZ.rpc = async function (name, args) {
  const { data, error } = await sb.rpc(name, args);
  if (error) throw error;
  return data;
};

// Invite links look like room.html?code=ABC123
BZ.cleanCode = (value) => String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);

// Returns { user, profile }, or sends the visitor to the login page
BZ.requireLogin = async function () {
  if (!sb) return new Promise(() => {});
  const { data: { session } } = await sb.auth.getSession();
  if (!session) {
    const code = BZ.cleanCode(new URLSearchParams(location.search).get("code"));
    if (code) sessionStorage.setItem("bz_code", code);
    location.replace("login.html");
    return new Promise(() => {});
  }
  const { data: profile, error } = await sb.from("profiles").select("*").eq("id", session.user.id).maybeSingle();
  if (error) throw error;
  if (!profile) {
    // The account was deleted, or was made before the SQL file was run
    await sb.auth.signOut();
    location.replace("login.html");
    return new Promise(() => {});
  }
  return { user: session.user, profile };
};

// Where to go after login: back to the invited room, or to the dashboard
BZ.afterLogin = function () {
  const code = sessionStorage.getItem("bz_code");
  sessionStorage.removeItem("bz_code");
  location.replace(code ? "room.html?code=" + encodeURIComponent(code) : "dashboard.html");
};

// Message to show on the next page, used when leaving a room
BZ.flash = (text, type) => sessionStorage.setItem("bz_flash", JSON.stringify({ text, type }));
(function showFlash() {
  const saved = sessionStorage.getItem("bz_flash");
  if (!saved) return;
  sessionStorage.removeItem("bz_flash");
  const { text, type } = JSON.parse(saved);
  BZ.toast(text, type, 5000);
})();
