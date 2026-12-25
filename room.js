// ============================================================
//  The room: joining, live player list, host controls, layout.
//  The other files (chat, truth-dare, ludo, voice, music) listen
//  to events from here with BZ.on("...").
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  const HEARTBEAT_MS = 20000;

  // ---------- tiny event bus ----------
  const listeners = {};
  BZ.on = (name, fn) => (listeners[name] = listeners[name] || []).push(fn);
  BZ.emit = (name, data) => (listeners[name] || []).forEach((fn) => {
    try { fn(data); } catch (e) { console.error(name, e); }
  });

  // ---------- shared room data ----------
  const R = (BZ.R = {
    code: BZ.cleanCode(new URLSearchParams(location.search).get("code")),
    id: null, me: null, room: null, players: [], game: {},
    online: new Set(),     // user ids connected right now
    names: {},             // user id -> username, also for people who left
    voice: {},             // user id -> voice connection state
    clockOffset: 0,        // server time minus this device's time
    session: crypto.randomUUID ? crypto.randomUUID() : String(Math.random()),
  });
  BZ.isHost = () => !!R.room && R.room.host_id === R.me.id;
  BZ.serverNow = () => Date.now() + R.clockOffset;

  let channel, dbChannel, heartbeatTimer, leaving = false, firstPlayerLoad = true;

  // Runs a room action and shows the reason if the database refuses it
  BZ.act = async function (name, args = {}, button, label) {
    const run = () => BZ.rpc(name, { p_room: R.id, ...args }).then(() => true);
    try {
      return button ? await BZ.busy(button, label || "…", run) : await run();
    } catch (error) {
      BZ.toast(BZ.friendlyError(error), "error");
      return false;
    }
  };

  // Sends a message to the other browsers in the room (used for voice signals)
  BZ.broadcast = (event, payload) => channel && channel.send({ type: "broadcast", event, payload });

  // Leaves the page. The database already knows, or is told by leave_room.
  function goToDashboard(text, type) {
    leaving = true;
    clearInterval(heartbeatTimer);
    BZ.emit("leaving");
    if (channel) sb.removeChannel(channel);
    if (dbChannel) sb.removeChannel(dbChannel);
    if (text) BZ.flash(text, type || "info");
    location.replace("dashboard.html");
  }

  // ---------- loading data ----------
  async function loadRoom() {
    const { data, error } = await sb.from("rooms").select("*").eq("id", R.id).maybeSingle();
    if (error) throw error;
    if (data) setRoom(data);
  }

  function setRoom(room) {
    const oldHost = R.room && R.room.host_id;
    R.room = room;
    if (oldHost && oldHost !== room.host_id) {
      BZ.toast(room.host_id === R.me.id ? "You are the host now" : (R.names[room.host_id] || "Someone") + " is the host now", "info");
    }
    $("host-panel").hidden = !BZ.isHost();
    BZ.emit("room", room);
  }

  let playersRequest = 0;
  BZ.loadPlayers = async function () {
    const request = ++playersRequest;
    const { data, error } = await sb.from("room_players")
      .select("id,user_id,joined_at,is_ludo_player,is_muted,profiles(username)")
      .eq("room_id", R.id).order("joined_at");
    if (error) throw error;
    if (request !== playersRequest || leaving) return;     // a newer request is on its way

    const before = R.players;
    R.players = data.map((p) => ({ ...p, username: p.profiles ? p.profiles.username : "Player" }));
    R.players.forEach((p) => (R.names[p.user_id] = p.username));

    if (!firstPlayerLoad) {
      const had = new Set(before.map((p) => p.user_id));
      const has = new Set(R.players.map((p) => p.user_id));
      R.players.filter((p) => !had.has(p.user_id)).forEach((p) => {
        BZ.toast(p.username + " joined the room");
        BZ.emit("system", p.username + " joined the room");
      });
      before.filter((p) => !has.has(p.user_id) && p.user_id !== R.me.id).forEach((p) => {
        BZ.toast(p.username + " left the room", "info");
        BZ.emit("system", p.username + " left the room");
      });
    }
    firstPlayerLoad = false;
    BZ.emit("players", R.players);
  };

  async function loadGame() {
    const { data, error } = await sb.from("game_state").select("*").eq("room_id", R.id).maybeSingle();
    if (error) throw error;
    if (data) setGame(data);
  }

  function setGame(row) {
    if (R.game.updated_at && new Date(row.updated_at) < new Date(R.game.updated_at)) return;   // arrived late
    for (const key of ["truth_dare_state", "ludo_state", "music_state", "updated_at"]) {
      if (row[key] !== undefined) R.game[key] = row[key];
    }
    BZ.emit("game", R.game);
  }

  async function refreshAll() {
    if (leaving || !R.id) return;
    await loadRoom();
    await Promise.all([BZ.loadPlayers(), loadGame()]);
  }
  const refreshQuietly = () => refreshAll().catch((e) => console.warn("refresh", e.message));

  // ---------- heartbeat: keeps your seat and drops people who closed the tab ----------
  async function heartbeat() {
    if (leaving) return;
    try {
      const started = Date.now();
      const beat = await BZ.rpc("heartbeat", { p_room: R.id });
      if (!beat.member) {
        // Away too long (for example the phone was locked), or removed by the host
        try {
          R.id = await BZ.rpc("join_room", { p_code: R.code });
          BZ.toast("You are back in the room", "info");
          BZ.emit("rejoined");
        } catch (error) {
          return goToDashboard(BZ.friendlyError(error), "error");
        }
      } else {
        R.clockOffset = beat.now - (started + Date.now()) / 2;
      }
      refreshQuietly();
    } catch (error) {
      console.warn("heartbeat", error.message);     // offline: the next beat tries again
    }
  }

  // ---------- realtime ----------
  function setConnection(state) {
    $("conn").dataset.state = state;
    $("conn").textContent = { on: "Live", wait: "Connecting", off: "Reconnecting" }[state];
  }

  async function connect() {
    await sb.realtime.setAuth();      // needed for the private channel below

    // Database changes: players, host, game state, music and chat
    dbChannel = sb.channel("db:" + R.id)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "rooms", filter: "id=eq." + R.id }, (change) => {
        setRoom({ ...R.room, ...change.new });
        BZ.loadPlayers().catch(() => {});
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "game_state", filter: "room_id=eq." + R.id },
        (change) => setGame(change.new))
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: "room_id=eq." + R.id },
        (change) => BZ.emit("chat_message", change.new))
      .subscribe((status) => {
        if (leaving) return;
        setConnection(status === "SUBSCRIBED" ? "on" : "off");
        if (status === "SUBSCRIBED") {
          refreshQuietly();                // catch up on anything missed while offline
          BZ.emit("connected");
        }
      });

    // Private channel: who is online, voice signals, "you were removed"
    channel = sb.channel("room:" + R.id, {
      config: { private: true, broadcast: { self: false }, presence: { key: R.me.id } },
    });
    channel
      .on("presence", { event: "sync" }, () => {
        R.online = new Set(Object.keys(channel.presenceState()));
        BZ.emit("presence");
      })
      .on("broadcast", { event: "voice_signal" }, ({ payload }) => BZ.emit("voice_signal", payload))
      .on("broadcast", { event: "voice_hello" }, ({ payload }) => {
        if (payload.from === R.me.id && payload.session !== R.session)
          return goToDashboard("This room is open in another tab, so this one was closed.", "info");
        BZ.emit("voice_hello", payload);
      })
      .on("broadcast", { event: "player_removed" }, ({ payload }) => {
        if (payload.user_id === R.me.id) heartbeat();      // confirms with the database first
      })
      .subscribe(async (status, error) => {
        if (leaving) return;
        if (status === "SUBSCRIBED") {
          await channel.track({ user_id: R.me.id });
          BZ.emit("signal_ready");
        } else if (status === "CHANNEL_ERROR") {
          console.warn("room channel", error && error.message);
        }
      });
  }

  // ---------- player list ----------
  function renderPlayers() {
    $("player-count").textContent = R.players.length;
    const list = $("players");
    const kept = {};
    [...list.children].forEach((li) => (kept[li.dataset.id] = true));

    list.replaceChildren(...R.players.map((p) => {
      const mine = p.user_id === R.me.id;
      const host = p.user_id === R.room.host_id;
      const away = !mine && R.online.size > 0 && !R.online.has(p.user_id);
      const voiceProblem = R.voice[p.user_id] === "failed";
      return BZ.el("li", { "data-id": p.user_id, class: (kept[p.user_id] ? "" : "enter ") + (away ? "away" : "") },
        BZ.el("span", { class: "avatar" }, p.username[0].toUpperCase()),
        BZ.el("div", { class: "who" },
          BZ.el("strong", {}, (host ? "👑 " : "🎮 ") + p.username),
          BZ.el("small", {}, [mine && "You", host && "Host", away && "Connecting", voiceProblem && "Voice can't connect"].filter(Boolean).join(", "))),
        BZ.el("span", { class: "mic-state " + (p.is_muted ? "off" : "on") }, p.is_muted ? "🔇 OFF" : "🎤 ON"),
        BZ.isHost() && !mine && BZ.el("button", { class: "btn btn-small btn-danger", type: "button", onclick: () => removePlayer(p) }, "Remove"));
    }));
  }
  ["players", "presence", "room", "voice_state"].forEach((name) => BZ.on(name, () => R.players.length && renderPlayers()));

  // Styled replacement for confirm()
  BZ.confirm = (text, yes) => new Promise((resolve) => {
    const dialog = BZ.el("dialog", { class: "glass dialog" },
      BZ.el("p", {}, text),
      BZ.el("form", { method: "dialog" },
        BZ.el("button", { class: "btn btn-ghost", value: "no" }, "Cancel"),
        BZ.el("button", { class: "btn btn-danger", value: "yes" }, yes)));
    dialog.addEventListener("close", () => { resolve(dialog.returnValue === "yes"); dialog.remove(); });
    document.body.append(dialog);
    dialog.showModal();
  });

  async function removePlayer(player) {
    if (!(await BZ.confirm(`Remove ${player.username}? They can't rejoin this room.`, "Remove"))) return;
    if (await BZ.act("kick_player", { p_user: player.user_id })) BZ.broadcast("player_removed", { user_id: player.user_id });
  }

  // ---------- tabs ----------
  let shownGame = null;
  function showTab(name) {
    document.querySelectorAll("[data-tab]").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === name));
    ["truth_dare", "ludo"].forEach((g) => ($("view-" + g).hidden = g !== name));
  }
  document.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
  BZ.on("room", (room) => {
    if (room.active_game && room.active_game !== shownGame) {      // the host switched games
      if (shownGame !== null) BZ.toast("Now playing " + (room.active_game === "ludo" ? "Ludo" : "Truth & Dare"), "info");
      showTab(room.active_game);
    } else if (shownGame === null) showTab("truth_dare");
    shownGame = room.active_game || "none";
  });

  // ---------- buttons ----------
  async function startGame(game, button) {
    if (game === "truth_dare" && R.game.truth_dare_state &&
        !(await BZ.confirm("Start Truth & Dare again from the beginning?", "Start again"))) return showTab(game);
    if (await BZ.act("start_game", { p_game: game }, button, "Starting…")) showTab(game);
  }
  BZ.startGame = startGame;
  $("host-td").addEventListener("click", (e) => startGame("truth_dare", e.currentTarget));
  $("host-ludo").addEventListener("click", (e) => startGame("ludo", e.currentTarget));

  function scrollToPanel(id) {
    const panel = $(id);
    panel.scrollIntoView({ behavior: "smooth", block: "start" });
    panel.classList.remove("flash");
    void panel.offsetWidth;
    panel.classList.add("flash");
  }
  $("host-music").addEventListener("click", () => scrollToPanel("music-panel"));
  document.querySelectorAll("[data-scroll]").forEach((b) => b.addEventListener("click", () => scrollToPanel(b.dataset.scroll)));

  $("copy-code").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(R.code);
    } catch {
      // Clipboard access is blocked on some phones: copy from a temporary box instead
      const box = BZ.el("textarea", { class: "offscreen" });
      box.value = R.code;
      document.body.append(box);
      box.select();
      const copied = document.execCommand("copy");
      box.remove();
      if (!copied) return BZ.toast("Copying is blocked here. The code is " + R.code, "info", 5000);
    }
    BZ.toast("Room code copied");
  });

  $("leave-room").addEventListener("click", async (event) => {
    if (!(await BZ.confirm("Leave this room?", "Leave"))) return;
    if (await BZ.act("leave_room", {}, event.target, "Leaving…")) goToDashboard("You left the room", "info");
  });

  // Browsers block sound until you tap the page. Voice and music both use this button.
  BZ.needSoundTap = () => ($("sound-unlock").hidden = false);
  document.addEventListener("click", () => {
    $("sound-unlock").hidden = true;
    BZ.emit("sound_unlocked");
  });

  // ---------- start ----------
  async function start() {
    const loader = $("loader");
    try {
      const { profile } = await BZ.requireLogin();
      if (R.code.length !== 6) return location.replace("dashboard.html");
      R.me = { id: profile.id, username: profile.username };
      R.id = await BZ.rpc("join_room", { p_code: R.code });
      $("room-code").textContent = R.code;
      document.title = "Room " + R.code + " | Bebbo Zone";
      await refreshAll();
      BZ.emit("ready");
      await connect();
      loader.remove();
      heartbeat();
      heartbeatTimer = setInterval(heartbeat, HEARTBEAT_MS);
      document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && heartbeat());
      window.addEventListener("online", heartbeat);
    } catch (error) {
      loader.replaceChildren(
        BZ.el("p", {}, BZ.friendlyError(error)),
        BZ.el("button", { class: "btn btn-primary", onclick: () => location.reload() }, "Try again"),
        BZ.el("a", { class: "btn btn-ghost", href: "dashboard.html" }, "Back to dashboard"));
    }
  }

  // Wait until chat.js, ludo.js and the others have loaded
  document.addEventListener("DOMContentLoaded", start);
})();
