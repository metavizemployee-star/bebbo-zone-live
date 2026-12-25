// ============================================================
//  Ludo. This file only DRAWS the board and sends clicks.
//  Dice, moves, captures and the winner are decided by the
//  database functions ludo_roll and ludo_move, so nobody can cheat
//  from the browser console.
// ============================================================
(function () {
  const view = document.getElementById("view-ludo");
  const COLORS = ["red", "green", "yellow", "blue"];

  // The 52 squares around the board as [column, row], starting at red's first square
  const TRACK = [
    [1,6],[2,6],[3,6],[4,6],[5,6],[6,5],[6,4],[6,3],[6,2],[6,1],[6,0],[7,0],[8,0],
    [8,1],[8,2],[8,3],[8,4],[8,5],[9,6],[10,6],[11,6],[12,6],[13,6],[14,6],[14,7],[14,8],
    [13,8],[12,8],[11,8],[10,8],[9,8],[8,9],[8,10],[8,11],[8,12],[8,13],[8,14],[7,14],[6,14],
    [6,13],[6,12],[6,11],[6,10],[6,9],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8],[0,7],[0,6],
  ];
  const SAFE = [0, 8, 13, 21, 26, 34, 39, 47];
  const YARD = [[0, 0], [9, 0], [9, 9], [0, 9]];             // top-left corner of each colour's yard
  const LANE = [(n) => [n, 7], (n) => [7, n], (n) => [14 - n, 7], (n) => [7, 14 - n]];
  const HOME = [[6.55, 7.5], [7.5, 6.55], [8.45, 7.5], [7.5, 8.45]];

  // Centre point of a token on the 15 x 15 board
  function place(color, position, token) {
    if (position === -1) {
      const [x, y] = YARD[color];
      return [x + (token % 2 ? 4 : 2), y + (token > 1 ? 4 : 2)];
    }
    if (position === 56) return HOME[color];
    const [c, r] = position > 50 ? LANE[color](position - 50) : TRACK[(color * 13 + position) % 52];
    return [c + 0.5, r + 0.5];
  }

  // ---------- board (drawn once) ----------
  function drawBoard() {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 15 15");
    svg.setAttribute("aria-hidden", "true");
    const add = (tag, attrs) => {
      const node = document.createElementNS(NS, tag);
      for (const k in attrs) node.setAttribute(k, attrs[k]);
      svg.append(node);
    };
    const cell = (x, y, cls) => add("rect", { x: x + 0.04, y: y + 0.04, width: 0.92, height: 0.92, rx: 0.16, class: cls });

    YARD.forEach(([x, y], c) => {
      add("rect", { x: x + 0.1, y: y + 0.1, width: 5.8, height: 5.8, rx: 0.9, class: "fill-" + COLORS[c] });
      add("rect", { x: x + 0.9, y: y + 0.9, width: 4.2, height: 4.2, rx: 0.7, class: "yard-in" });
      [[2, 2], [4, 2], [2, 4], [4, 4]].forEach(([dx, dy]) =>
        add("circle", { cx: x + dx, cy: y + dy, r: 0.62, class: "spot spot-" + COLORS[c] }));
    });
    TRACK.forEach(([x, y], i) => {
      cell(x, y, i % 13 === 0 ? "fill-" + COLORS[i / 13] : "cell");
      if (SAFE.includes(i)) {
        const points = [...Array(10)].map((_, k) => {
          const radius = k % 2 ? 0.14 : 0.33, a = (Math.PI * k) / 5 - Math.PI / 2;
          return (x + 0.5 + radius * Math.cos(a)).toFixed(3) + "," + (y + 0.5 + radius * Math.sin(a)).toFixed(3);
        });
        add("polygon", { points: points.join(" "), class: i % 13 === 0 ? "star light" : "star" });
      }
    });
    COLORS.forEach((name, c) => { for (let n = 1; n <= 5; n++) cell(...LANE[c](n), "fill-" + name); });
    ["6,6 6,9 7.5,7.5", "6,6 9,6 7.5,7.5", "9,6 9,9 7.5,7.5", "6,9 9,9 7.5,7.5"].forEach((points, c) =>
      add("polygon", { points, class: "home fill-" + COLORS[c] }));
    return svg;
  }

  // ---------- match screen (built once per match) ----------
  let ui = null, lastSeq = 0, sending = false;

  function buildMatch() {
    ui = {
      seats: BZ.el("div", { class: "ludo-seats" }),
      board: BZ.el("div", { class: "ludo-board" }, drawBoard()),
      dice: BZ.el("button", { class: "dice", type: "button", "data-face": "1", onclick: roll }, ...Array.from({ length: 9 }, () => BZ.el("i"))),
      status: BZ.el("p", { class: "ludo-status", "aria-live": "polite" }),
      tools: BZ.el("div", { class: "ludo-tools" }),
      tokens: {},
    };
    view.replaceChildren(BZ.el("div", { class: "ludo" }, ui.seats, ui.board,
      BZ.el("div", { class: "ludo-controls" }, ui.dice, ui.status), ui.tools));
  }

  const state = () => BZ.R.game.ludo_state;
  const myTurn = (s) => s.status === "playing" && s.players[s.turn].id === BZ.R.me.id;

  async function roll() {
    const s = state();
    if (sending || !myTurn(s) || s.phase !== "roll") return;
    sending = true;
    ui.dice.classList.add("rolling");
    ui.dice.disabled = true;
    const ok = await BZ.act("ludo_roll");
    sending = false;
    if (!ok) { ui.dice.classList.remove("rolling"); render(); }
    // If the live update already arrived, stop the animation; otherwise it stops when it arrives
    setTimeout(() => ui && ui.dice.classList.remove("rolling"), 1500);
  }

  async function move(token) {
    const s = state();
    if (sending || !myTurn(s) || s.phase !== "move" || !s.movable.includes(token)) return;
    sending = true;
    await BZ.act("ludo_move", { p_token: token });
    sending = false;
    render();
  }

  // Walks a token square by square
  function walk(node, color, from, to, token, dx) {
    if (!node.animate || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const steps = [];
    for (let p = from; p <= to; p++) steps.push(place(color, p, token));
    node.getAnimations().forEach((a) => a.cancel());
    node.animate(steps.map(([x, y], i) => ({
      left: ((x + (i === steps.length - 1 ? dx : 0)) / 15) * 100 + "%", top: (y / 15) * 100 + "%",
    })), { duration: Math.max(200, 130 * (steps.length - 1)), easing: "linear" });
  }

  function placeTokens(s, animateLast) {
    // Count tokens per square so tokens that share one sit side by side
    const groups = {};
    s.players.forEach((p, pi) => !p.left && p.tokens.forEach((pos, t) => {
      const key = place(p.color, pos, t).join();
      (groups[key] = groups[key] || []).push(pi + "-" + t);
    }));

    const present = new Set();
    s.players.forEach((p, pi) => {
      if (p.left) return;
      p.tokens.forEach((pos, t) => {
        const id = pi + "-" + t;
        present.add(id);
        let node = ui.tokens[id];
        if (!node) {
          node = ui.tokens[id] = BZ.el("button", { type: "button", class: "token " + COLORS[p.color], onclick: () => move(t) }, BZ.el("i"));
          ui.board.append(node);
        }
        const [x, y] = place(p.color, pos, t);
        const group = groups[[x, y].join()], n = group.length;
        const dx = n > 1 ? (group.indexOf(id) - (n - 1) / 2) * Math.min(0.42, 1 / n) : 0;
        node.style.left = ((x + dx) / 15) * 100 + "%";
        node.style.top = (y / 15) * 100 + "%";
        node.classList.toggle("small", n > 1);

        const canMove = myTurn(s) && s.phase === "move" && s.movable.includes(t) && s.players[s.turn] === p;
        node.classList.toggle("can-move", canMove);
        node.disabled = !canMove;
        node.setAttribute("aria-label", `${p.name}, token ${t + 1}` + (canMove ? ", move " + s.dice : ""));

        const last = s.last;
        if (animateLast && last && last.type === "move" && last.player === pi && last.token === t)
          walk(node, p.color, last.from, last.to, t, dx);
      });
    });
    for (const id in ui.tokens) if (!present.has(id)) { ui.tokens[id].remove(); delete ui.tokens[id]; }
  }

  // ---------- messages ----------
  function describe(s) {
    const last = s.last, turnName = s.players[s.turn].name, mine = myTurn(s);
    let before = "";
    if (last) {
      const who = s.players[last.player].name;
      if (last.type === "roll") {
        if (last.note === "no_move") before = `${who} rolled ${last.dice} and can't move. `;
        else if (last.note === "three_sixes") before = `${who} rolled three sixes and loses the turn. `;
        else before = `${who} rolled ${last.dice}. `;
      } else if (last.type === "move" && last.captured.length) before = `${who} captured ${s.players[last.captured[0].player].name}! `;
      else if (last.type === "move" && last.to === 56) before = `${who} got a token home! `;
      else if (last.type === "left") before = `${who} left the match. `;
      else if (last.type === "skip") before = `${who} was skipped. `;
    }
    if (s.phase === "move") return before + (mine ? "Tap a glowing token." : `${turnName} is choosing a token.`);
    return before + (mine ? "Your turn. Tap the dice!" : `${turnName}'s turn.`);
  }

  function announce(s) {
    const last = s.last;
    if (!last) return;
    if (last.type === "move" && last.captured.length)
      BZ.toast(`${s.players[last.player].name} captured ${s.players[last.captured[0].player].name}`, "info");
    if (s.status === "finished") BZ.toast(`${s.players[s.winner].name} wins Ludo! 🏆`, "ok", 5000);
    else if (myTurn(s) && s.phase === "roll" && last.player !== s.turn) BZ.toast("Your turn in Ludo", "info");
  }

  function renderMatch(s) {
    if (!ui) buildMatch();
    const isNew = s.seq !== lastSeq;
    const live = isNew && lastSeq > 0;
    lastSeq = s.seq;

    ui.seats.replaceChildren(...s.players.map((p, i) => BZ.el("div", {
      class: `seat ${COLORS[p.color]}` + (s.status === "playing" && i === s.turn ? " active" : "") + (p.left ? " left" : ""),
    }, BZ.el("strong", {}, p.name), BZ.el("small", {}, p.left ? "Left" : p.tokens.filter((t) => t === 56).length + " of 4 home"))));

    placeTokens(s, live);

    const last = s.last;
    if (last && last.type === "roll" && isNew) {
      ui.dice.classList.toggle("rolling", live);
      const dice = ui.dice;
      setTimeout(() => { dice.dataset.face = last.dice; dice.classList.remove("rolling"); }, live ? 450 : 0);
    }
    const canRoll = myTurn(s) && s.phase === "roll" && !sending;
    ui.dice.disabled = !canRoll;
    ui.dice.classList.toggle("ready", canRoll);
    ui.dice.setAttribute("aria-label", canRoll ? "Roll the dice" : "Dice, showing " + ui.dice.dataset.face);

    const seated = s.players.find((p) => p.id === BZ.R.me.id && !p.left);
    const host = BZ.isHost();
    const tools = [];
    if (s.status === "finished") {
      ui.status.replaceChildren(BZ.el("span", { class: "winner" }, `🏆 ${s.players[s.winner].name} wins!`));
      if (host) tools.push(BZ.el("button", { class: "btn btn-primary", type: "button", onclick: (e) => BZ.act("ludo_restart", {}, e.currentTarget, "Restarting…") }, "Restart"));
      else tools.push(BZ.el("p", { class: "muted small" }, "The host can start a new match."));
    } else {
      ui.status.textContent = describe(s);
      if (!seated) tools.push(BZ.el("p", { class: "muted small" }, "You are watching this match."));
      if (host && !myTurn(s)) tools.push(BZ.el("button", { class: "btn btn-small btn-ghost", type: "button", onclick: (e) => BZ.act("ludo_skip", {}, e.currentTarget, "Skipping…") }, "Skip turn"));
      if (seated) tools.push(BZ.el("button", { class: "btn btn-small btn-ghost", type: "button", onclick: quit }, "Quit match"));
      if (host) tools.push(BZ.el("button", { class: "btn btn-small btn-ghost", type: "button", onclick: restart }, "Restart"));
    }
    ui.tools.replaceChildren(...tools);
    if (live) announce(s);
  }

  async function quit() {
    if (await BZ.confirm("Quit this Ludo match? You can keep watching.", "Quit match")) BZ.act("ludo_seat", { p_sit: false });
  }
  async function restart() {
    if (await BZ.confirm("Stop this match and go back to the seats?", "Restart")) BZ.act("ludo_restart");
  }

  // ---------- seats before a match ----------
  function renderLobby(started) {
    ui = null;
    lastSeq = 0;
    const R = BZ.R, host = BZ.isHost();
    if (!started) {
      view.replaceChildren(BZ.el("div", { class: "game-empty" },
        BZ.el("h2", {}, "Ludo"),
        BZ.el("p", { class: "muted" }, host ? "Open the board, then 2 to 4 players take a seat." : "Waiting for the host to open Ludo."),
        host && BZ.el("button", { class: "btn btn-primary btn-big", type: "button", onclick: (e) => BZ.startGame("ludo", e.currentTarget) }, "Start Ludo")));
      return;
    }
    const seated = R.players.filter((p) => p.is_ludo_player);
    const watching = R.players.filter((p) => !p.is_ludo_player);
    const mine = seated.some((p) => p.user_id === R.me.id);
    const sit = (value, label) => (e) => BZ.act("ludo_seat", { p_sit: value }, e.currentTarget, label);

    view.replaceChildren(BZ.el("div", { class: "ludo-lobby" },
      BZ.el("h2", {}, "Ludo players"),
      BZ.el("ol", { class: "seat-list" }, [0, 1, 2, 3].map((i) =>
        BZ.el("li", { class: seated[i] ? "taken" : "" }, seated[i] ? "☑ " + seated[i].username : "Empty seat"))),
      mine
        ? BZ.el("button", { class: "btn btn-ghost", type: "button", onclick: sit(false, "Leaving seat…") }, "Give up my seat")
        : BZ.el("button", { class: "btn btn-mint btn-big", type: "button", disabled: seated.length >= 4, onclick: sit(true, "Taking seat…") }, seated.length >= 4 ? "All seats taken" : "Take a seat"),
      host
        ? BZ.el("button", { class: "btn btn-primary btn-big", type: "button", disabled: seated.length < 2, onclick: (e) => BZ.act("ludo_start", {}, e.currentTarget, "Starting match…") }, seated.length < 2 ? "Need 2 players to start" : "Start match")
        : BZ.el("p", { class: "muted" }, seated.length < 2 ? "Waiting for at least 2 players." : "Waiting for the host to start the match."),
      watching.length > 0 && BZ.el("div", { class: "spectators" },
        BZ.el("h3", {}, "Spectators"), BZ.el("p", {}, watching.map((p) => p.username).join(", ")))));
  }

  function render() {
    if (!BZ.R.room) return;
    const s = state();
    if (!s || s.status === "lobby") renderLobby(!!s);
    else renderMatch(s);
  }

  BZ.on("game", render);
  BZ.on("room", render);
  BZ.on("players", render);
})();
