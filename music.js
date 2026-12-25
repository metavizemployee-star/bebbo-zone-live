// ============================================================
//  Synchronized music. The host controls it.
//  To add a song: put the file in assets/music/ and add a line here.
//  Only use music you have permission to use.
// ============================================================
const songs = [
  { title: "Chill Lobby", file: "assets/music/chill-lobby.mp3" },
  { title: "Dice Bounce", file: "assets/music/dice-bounce.mp3" },
  { title: "Final Token", file: "assets/music/final-token.mp3" },
];

(function () {
  const $ = (id) => document.getElementById(id);
  const audio = new Audio();
  audio.preload = "auto";
  const seek = $("music-seek"), volume = $("music-volume");
  const toggle = document.querySelector('[data-music="toggle"]');
  let current = -1, wasPlaying = null, dragging = false;

  const state = () => BZ.R.game.music_state || { index: 0, playing: false, position: 0, at: 0 };
  const songOf = (s) => songs[s.index % songs.length];

  // Where the song should be right now, worked out from the shared state
  function target(s) {
    let position = s.position + (s.playing ? Math.max(0, BZ.serverNow() - s.at) / 1000 : 0);
    if (audio.duration) position %= audio.duration;
    return position;
  }

  function apply() {
    if (!BZ.R.room) return;
    const s = state(), index = s.index % songs.length;
    if (index !== current) {
      current = index;
      audio.src = songs[index].file;
    }
    if (audio.readyState >= 1 && !audio.seeking && Math.abs(audio.currentTime - target(s)) > (s.playing ? 0.6 : 0.1)) audio.currentTime = target(s);
    if (s.playing && audio.paused) {
      audio.play().catch((e) => { if (e.name === "NotAllowedError") BZ.needSoundTap(); });
    } else if (!s.playing && !audio.paused) audio.pause();

    if (wasPlaying !== null && s.playing && !wasPlaying) BZ.toast("Music started");
    wasPlaying = s.playing;
    paint();
  }

  function paint() {
    const s = state(), host = BZ.isHost();
    $("song-name").textContent = "🎵 " + songOf(s).title;
    toggle.textContent = s.playing ? "⏸ Pause" : "▶ Play";
    $("music-buttons").hidden = !host;
    seek.disabled = !host;
    $("music-note").textContent = host ? "Everyone in the room hears what you play."
      : s.playing ? "The host controls the music." : "Paused. The host controls the music.";
    if (!dragging) seek.value = audio.duration ? (target(s) / audio.duration) * 1000 : 0;
  }

  const share = (index, playing, position, button) =>
    BZ.act("music_set", { p_index: (index + songs.length) % songs.length, p_playing: playing, p_position: position }, button, button && "…")
      .then(apply);

  document.querySelectorAll("[data-music]").forEach((button) => button.addEventListener("click", () => {
    const s = state(), index = s.index % songs.length;
    if (button.dataset.music === "prev") return share(index - 1, s.playing, 0);
    if (button.dataset.music === "next") return share(index + 1, s.playing, 0);
    if (!s.playing) audio.play().catch(() => {});       // phones only allow sound straight from the tap
    share(index, !s.playing, target(s));
  }));

  seek.addEventListener("input", () => (dragging = true));
  seek.addEventListener("change", () => {
    dragging = false;
    if (audio.duration) share(state().index, state().playing, (seek.value / 1000) * audio.duration);
  });

  // When a song ends the host moves everyone to the next one
  audio.addEventListener("ended", () => {
    if (BZ.isHost() && state().playing) share(state().index + 1, true, 0);
  });
  audio.addEventListener("loadedmetadata", apply);
  audio.addEventListener("error", () => current >= 0 && BZ.toast("Can't load " + songs[current].title, "error"));

  // Volume is personal, so it stays on this device
  try { volume.value = localStorage.getItem("bz_volume") ?? 40; } catch {}
  const setVolume = () => (audio.volume = volume.value / 100);
  setVolume();
  volume.addEventListener("input", () => {
    setVolume();
    try { localStorage.setItem("bz_volume", volume.value); } catch {}
  });

  setInterval(() => BZ.R.room && state().playing && !audio.ended && apply(), 2000);   // corrects drift
  setInterval(() => BZ.R.room && state().playing && paint(), 500);                    // moves the slider
  BZ.on("game", apply);
  BZ.on("room", paint);
  BZ.on("sound_unlocked", () => state().playing && audio.paused && apply());
  BZ.on("leaving", () => audio.pause());
})();
