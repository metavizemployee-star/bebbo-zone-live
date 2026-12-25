// Room chat. Messages are saved in Supabase and arrive through Realtime.
(function () {
  const $ = (id) => document.getElementById(id);
  const log = $("chat-log"), form = $("chat-form"), input = $("chat-input");
  const panel = $("chat-panel"), badge = $("chat-badge");
  const seen = new Set();
  const MAX_LENGTH = 300;
  let unread = 0;

  const isDrawer = () => matchMedia("(max-width: 899px)").matches;
  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  const toBottom = () => (log.scrollTop = log.scrollHeight);

  function addLine(node, forceScroll) {
    const stick = forceScroll || nearBottom();
    log.querySelector(".empty")?.remove();
    log.append(node);
    while (log.children.length > 200) log.firstChild.remove();
    if (stick) toBottom();
  }

  function addMessage(message, live) {
    if (seen.has(message.id)) return;
    seen.add(message.id);
    const mine = message.user_id === BZ.R.me.id;
    const name = (message.profiles && message.profiles.username) || BZ.R.names[message.user_id] || "Player";
    const time = new Date(message.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    // BZ.el adds text as plain text, so HTML inside a message is shown, never run
    addLine(BZ.el("div", { class: "msg" + (mine ? " mine" : "") },
      BZ.el("div", { class: "msg-head" }, BZ.el("strong", {}, name), BZ.el("time", {}, time)),
      BZ.el("p", {}, message.message)), mine);

    if (live && !mine && isDrawer() && !panel.classList.contains("open")) {
      unread++;
      badge.textContent = unread > 9 ? "9+" : unread;
      badge.hidden = false;
    }
  }

  async function loadHistory() {
    const { data, error } = await sb.from("messages")
      .select("id,user_id,message,created_at,profiles(username)")
      .eq("room_id", BZ.R.id).order("created_at", { ascending: false }).limit(60);
    if (error) return console.warn("chat", error.message);
    data.reverse().forEach((m) => addMessage(m, false));
    if (!log.children.length) log.append(BZ.el("p", { class: "empty muted" }, "No messages yet. Say hi!"));
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();                       // the Enter key ends up here too
    const text = input.value.trim();
    if (!text) return BZ.toast("Type a message first", "info");
    if (text.length > MAX_LENGTH) return BZ.toast("Messages can have up to 300 characters", "error");
    const button = form.querySelector("button");
    if (button.disabled) return;
    button.disabled = true;
    // No user id is sent: the database fills it in from the login
    const { error } = await sb.from("messages").insert({ room_id: BZ.R.id, message: text });
    button.disabled = false;
    if (error) return BZ.toast(BZ.friendlyError(error), "error");
    if (input.value.trim() === text) input.value = "";
    BZ.toast("Message sent", "ok", 1000);
  });

  // ---------- drawer on phones ----------
  function openChat() {
    if (!isDrawer()) return input.focus();
    panel.classList.add("open");
    unread = 0;
    badge.hidden = true;
    toBottom();
  }
  document.querySelectorAll("[data-open-chat]").forEach((b) => b.addEventListener("click", openChat));
  $("chat-close").addEventListener("click", () => panel.classList.remove("open"));
  document.addEventListener("keydown", (e) => e.key === "Escape" && panel.classList.remove("open"));

  BZ.on("connected", loadHistory);                // also fills gaps after a reconnect
  BZ.on("chat_message", (message) => addMessage(message, true));
  BZ.on("system", (text) => addLine(BZ.el("p", { class: "system" }, text)));
})();
