// ============================================================
//  Truth & Dare
//  Edit the two lists below to change the questions.
//  The database picks a NUMBER from the list, and every browser
//  shows the item with that number, so everyone sees the same one.
// ============================================================
const truthQuestions = [
  "What is your most embarrassing moment?",
  "What is the silliest thing you have ever cried about?",
  "What is a lie you told that got completely out of hand?",
  "Who in this room would you trust with your phone unlocked?",
  "What is the worst gift you have ever received?",
  "What song do you secretly love but would never admit?",
  "What is the weirdest dream you still remember?",
  "What is the longest you have gone without a shower?",
  "What was your most useless purchase ever?",
  "Which app do you waste the most time on?",
  "What is a food everyone loves but you can't stand?",
  "What is the last thing you searched for online?",
  "Have you ever pretended to be sick to skip something? What was it?",
  "What is your most annoying habit?",
  "What is the funniest nickname you have ever had?",
  "What is something you were wrong about for years?",
  "Who was your first celebrity crush?",
  "What is the strangest thing you have eaten?",
  "What is one thing you would change about your school or work?",
  "When did you last laugh at the worst possible moment?",
  "What is a skill you pretend to have?",
  "What is the most childish thing you still do?",
  "What message did you once send to the wrong person?",
  "If you swapped lives with someone here for a day, who would it be?",
  "What is a small thing that makes you unreasonably angry?",
  "What is the worst haircut you have ever had?",
  "What is a compliment you still remember?",
  "What were you most afraid of as a kid?",
  "What is the biggest risk you have ever taken?",
  "What is something you have never told this group?",
  "What is the most trouble you ever got into at school?",
  "What would you do first if you won a million?",
];

const dareChallenges = [
  "Do your funniest voice for 10 seconds.",
  "Talk like a robot until your next turn.",
  "Sing the chorus of any song you like.",
  "Say the alphabet backwards as far as you can.",
  "Give a compliment to every player in the room.",
  "Tell a joke. If nobody laughs, tell another one.",
  "Make three animal sounds and let everyone guess them.",
  "Speak in rhymes for the next minute.",
  "Give a 20 second news report about your day.",
  "Sell the nearest object to the group like a TV advert.",
  "Let the group choose a silly nickname for you for this game.",
  "Do your best evil villain laugh.",
  "Say a tongue twister three times fast.",
  "Describe your last meal like a fancy food critic.",
  "Commentate on this room like a cricket match for 20 seconds.",
  "Send only emojis in chat until your next turn.",
  "Imitate another player until someone guesses who it is.",
  "Whisper everything you say until your next turn.",
  "Make up a short song about the player who joined last.",
  "Do 10 jumping jacks and count them out loud.",
  "Stay silent for one full minute while others try to make you laugh.",
  "Tell a scary story in under 30 seconds.",
  "Speak in slow motion until your next turn.",
  "Tell the group about the last photo you took.",
  "Say something nice about the player you beat most often.",
  "Do a dramatic reading of the last chat message.",
  "Invent a new word and use it in three sentences.",
  "Beatbox for 15 seconds.",
  "Pretend to be a waiter and take an order from another player.",
  "Give a motivational speech to your shoe.",
  "Name 10 fruits in 10 seconds.",
  "Answer the next three questions with a question.",
];

(function () {
  const view = document.getElementById("view-truth_dare");
  let lastKey = "";

  function choose(type, count, event) {
    view.querySelectorAll("button").forEach((b) => b !== event.currentTarget && (b.disabled = true));
    BZ.act("td_choose", { p_type: type, p_count: count }, event.currentTarget, "Picking…")
      .then((ok) => { if (!ok) render(true); });
  }

  function render(force) {
    const R = BZ.R;
    if (!R.room) return;
    const s = R.game.truth_dare_state;
    const host = BZ.isHost();

    // Only redraw when something visible changed, so animations don't restart
    const key = JSON.stringify([s, host, s && R.names[s.current]]);
    if (!force && key === lastKey) return;
    lastKey = key;

    if (!s) {
      view.replaceChildren(BZ.el("div", { class: "game-empty" },
        BZ.el("h2", {}, "Truth & Dare"),
        BZ.el("p", { class: "muted" }, host ? "Start when everyone is here." : "Waiting for the host to start."),
        host && BZ.el("button", { class: "btn btn-primary btn-big", type: "button",
          onclick: (e) => BZ.startGame("truth_dare", e.currentTarget) }, "Start Truth & Dare")));
      return;
    }

    const myTurn = s.current === R.me.id;
    const name = R.names[s.current] || "Player";
    const parts = [
      BZ.el("div", { class: "td-player" },
        BZ.el("small", {}, "Current player"),
        BZ.el("strong", {}, myTurn ? name + " (you)" : name)),
    ];

    if (s.phase === "choose") {
      parts.push(myTurn
        ? BZ.el("div", { class: "td-choices" },
            BZ.el("button", { class: "td-choice truth", type: "button", onclick: (e) => choose("truth", truthQuestions.length, e) }, "Truth"),
            BZ.el("button", { class: "td-choice dare", type: "button", onclick: (e) => choose("dare", dareChallenges.length, e) }, "Dare"))
        : BZ.el("p", { class: "td-wait" }, name + " is choosing"));
      if (host && !myTurn) parts.push(BZ.el("button", { class: "btn btn-ghost", type: "button",
        onclick: (e) => BZ.act("td_next", {}, e.currentTarget, "Skipping…") }, "Skip " + name));
    } else {
      const list = s.type === "truth" ? truthQuestions : dareChallenges;
      parts.push(BZ.el("div", { class: "td-card " + s.type },
        BZ.el("small", {}, s.type === "truth" ? "Truth" : "Dare"),
        BZ.el("p", {}, list[s.index % list.length])));
      parts.push(myTurn || host
        ? BZ.el("button", { class: "btn btn-primary btn-big", type: "button",
            onclick: (e) => BZ.act("td_next", {}, e.currentTarget, "Next player…") }, "Next player")
        : BZ.el("p", { class: "muted" }, "Waiting for " + name + " to finish"));
    }
    view.replaceChildren(BZ.el("div", { class: "td" }, parts));
  }

  BZ.on("game", () => render());
  BZ.on("room", () => render());
  BZ.on("players", () => render());
})();
