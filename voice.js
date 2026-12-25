// ============================================================
//  Voice chat: direct WebRTC between browsers.
//  Supabase Realtime only carries the connection messages
//  (offer, answer, ICE candidates). The sound never touches it.
//
//  Each browser tab has a session id. When someone refreshes, the
//  new session id tells everybody to throw the old connection away.
// ============================================================
(function () {
  const ICE_SERVERS = [
    { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
  ];
  const MAX_RETRIES = 3;

  const R = BZ.R;
  const peers = new Map();        // user id -> connection
  const sessions = new Map();     // user id -> that person's current session id
  let micTrack = null, micStream = null, switching = false;

  const send = (id, data) => BZ.broadcast("voice_signal",
    { from: R.me.id, fromSession: R.session, to: id, toSession: sessions.get(id), ...data });

  function setState(id, value) {
    if (R.voice[id] === value) return;
    R.voice[id] = value;
    BZ.emit("voice_state");
  }

  // ---------- one connection per person ----------
  function closePeer(id) {
    const peer = peers.get(id);
    if (!peer) return;
    peers.delete(id);
    clearTimeout(peer.candidateTimer);
    peer.pc.onnegotiationneeded = peer.pc.onicecandidate = peer.pc.ontrack = peer.pc.onconnectionstatechange = null;
    peer.pc.close();
    peer.audio.srcObject = null;
    peer.audio.remove();
    setState(id, undefined);
  }

  function getPeer(id) {
    if (peers.has(id)) return peers.get(id);
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const audio = BZ.el("audio", { autoplay: true, playsinline: true });
    document.body.append(audio);
    const peer = {
      pc, audio, sender: null, retries: 0, outbox: [], waiting: [], candidateTimer: null,
      polite: R.me.id < id,       // if both sides call at once, the polite one gives way
      makingOffer: false, ignoreOffer: false,
    };
    peers.set(id, peer);

    pc.onnegotiationneeded = async () => {
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        send(id, { description: pc.localDescription });
      } catch (error) {
        console.warn("voice offer", error);
      } finally {
        peer.makingOffer = false;
      }
    };
    pc.onicecandidate = ({ candidate }) => {      // sent in small batches to save messages
      if (!candidate) return;
      peer.outbox.push(candidate);
      clearTimeout(peer.candidateTimer);
      peer.candidateTimer = setTimeout(() => send(id, { candidates: peer.outbox.splice(0) }), 120);
    };
    pc.ontrack = ({ track }) => {
      audio.srcObject = new MediaStream([track]);
      playAudio(audio);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") {
        peer.retries = 0;
        setState(id, "connected");
      } else if (pc.connectionState === "failed") {
        if (peer.retries++ < MAX_RETRIES) {
          setState(id, "connecting");
          pc.restartIce();
        } else {
          setState(id, "failed");
          BZ.toast("Voice can't connect to " + (R.names[id] || "a player") + ". One of the networks blocks it.", "error");
        }
      }
    };
    return peer;
  }

  function playAudio(audio) {
    audio.play().catch((error) => { if (error.name === "NotAllowedError") BZ.needSoundTap(); });
  }

  // Send my microphone to one person
  function callPeer(id) {
    if (!micTrack || !sessions.has(id) || id === R.me.id) return;
    const peer = getPeer(id);
    if (peer.pc.connectionState === "failed") { closePeer(id); return callPeer(id); }
    if (peer.sender) peer.sender.replaceTrack(micTrack).catch((e) => console.warn("voice track", e));
    else peer.sender = peer.pc.addTrack(micTrack, micStream);     // starts the offer automatically
  }

  // ---------- messages from other browsers ----------
  function meet(id, session) {
    if (sessions.get(id) === session) return;
    closePeer(id);
    sessions.set(id, session);
    callPeer(id);
  }

  async function isInRoom(id) {
    if (R.players.some((p) => p.user_id === id)) return true;
    await BZ.loadPlayers().catch(() => {});       // they may have joined a second ago
    return R.players.some((p) => p.user_id === id);
  }

  // Signals are handled strictly one after another
  let queue = Promise.resolve();
  const inOrder = (fn) => (queue = queue.then(fn).catch((e) => console.warn("voice", e)));

  BZ.on("voice_hello", (m) => inOrder(async () => {
    if (!m.from || m.from === R.me.id || !(await isInRoom(m.from))) return;
    if (!m.reply) BZ.broadcast("voice_hello", { from: R.me.id, session: R.session, reply: true });
    meet(m.from, m.session);
  }));

  BZ.on("voice_signal", (m) => inOrder(async () => {
    if (m.to !== R.me.id || m.toSession !== R.session || !(await isInRoom(m.from))) return;
    meet(m.from, m.fromSession);
    const peer = getPeer(m.from), pc = peer.pc;

    if (m.description) {
      const clash = m.description.type === "offer" && (peer.makingOffer || pc.signalingState !== "stable");
      peer.ignoreOffer = !peer.polite && clash;
      if (peer.ignoreOffer) return;
      if (m.description.type === "answer" && pc.signalingState !== "have-local-offer") return;
      await pc.setRemoteDescription(m.description);
      for (const c of peer.waiting.splice(0)) await pc.addIceCandidate(c).catch(() => {});
      if (m.description.type === "offer") {
        await pc.setLocalDescription();
        send(m.from, { description: pc.localDescription });
      }
    }
    for (const c of m.candidates || []) {
      if (!pc.remoteDescription) peer.waiting.push(c);
      else await pc.addIceCandidate(c).catch((e) => { if (!peer.ignoreOffer) console.warn("voice candidate", e.message); });
    }
  }));

  // ---------- microphone button ----------
  const buttons = document.querySelectorAll("[data-mic]");
  function paint(label) {
    buttons.forEach((b) => {
      b.textContent = label || (micTrack ? "🔴 Mic On" : "🎤 Turn Mic On");
      b.classList.toggle("live", !!micTrack);
      b.setAttribute("aria-pressed", !!micTrack);
      b.disabled = !!label;
    });
  }

  async function micOn() {
    if (!navigator.mediaDevices || !window.RTCPeerConnection)
      return BZ.toast("Voice needs an https:// address (or localhost) and a modern browser", "error");
    paint("Connecting voice…");
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (error) {
      paint();
      return BZ.toast({
        NotAllowedError: "Microphone is blocked. Allow it in your browser's site settings.",
        NotFoundError: "No microphone found on this device",
        NotReadableError: "Another app is using your microphone",
      }[error.name] || "Could not start the microphone", "error");
    }
    micTrack = micStream.getAudioTracks()[0];
    micTrack.onended = () => micOff();            // unplugged, or permission removed
    paint();
    sessions.forEach((_, id) => callPeer(id));
    if (await BZ.act("set_muted", { p_muted: false })) BZ.toast("Mic enabled");
  }

  async function micOff(quiet) {
    if (!micTrack) return;
    micTrack.onended = null;
    micStream.getTracks().forEach((t) => t.stop());     // really releases the microphone
    micTrack = micStream = null;
    peers.forEach((p) => p.sender && p.sender.replaceTrack(null).catch(() => {}));
    paint();
    if (quiet) return;
    if (await BZ.act("set_muted", { p_muted: true })) BZ.toast("Mic turned off", "info");
  }

  buttons.forEach((b) => b.addEventListener("click", async () => {
    if (switching) return;
    switching = true;
    try { await (micTrack ? micOff() : micOn()); } finally { switching = false; }
  }));

  // ---------- room events ----------
  BZ.on("signal_ready", () => BZ.broadcast("voice_hello", { from: R.me.id, session: R.session }));
  BZ.on("rejoined", () => {
    if (micTrack) BZ.act("set_muted", { p_muted: false });
    BZ.broadcast("voice_hello", { from: R.me.id, session: R.session });
  });
  BZ.on("players", (players) => {
    const here = new Set(players.map((p) => p.user_id));
    [...sessions.keys()].forEach((id) => {
      if (!here.has(id)) { closePeer(id); sessions.delete(id); }
    });
  });
  BZ.on("sound_unlocked", () => peers.forEach((p) => p.audio.srcObject && p.audio.paused && playAudio(p.audio)));
  BZ.on("leaving", () => { micOff(true); [...peers.keys()].forEach(closePeer); });
})();
