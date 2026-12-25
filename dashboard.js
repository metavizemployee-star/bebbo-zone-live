// Dashboard: profile, create room, join room, logout
(async function () {
  const $ = (id) => document.getElementById(id);
  const openRoom = (code) => (location.href = "room.html?code=" + encodeURIComponent(code));

  try {
    const { user, profile } = await BZ.requireLogin();
    $("welcome-name").textContent = profile.username;
    $("profile-name").textContent = profile.username;
    $("profile-avatar").textContent = profile.username[0].toUpperCase();
    $("profile-email").textContent = user.email || "";
    $("loader").remove();
  } catch (error) {
    $("loader").querySelector("p").textContent = BZ.friendlyError(error);
    $("loader").querySelector(".spinner").remove();
    $("loader").append(BZ.el("button", { class: "btn btn-primary", onclick: () => location.reload() }, "Try again"));
    return;
  }

  $("create-room").addEventListener("click", (event) =>
    BZ.busy(event.currentTarget, "Creating room…", async () => {
      const code = await BZ.rpc("create_room");
      BZ.flash("Room created", "ok");
      openRoom(code);
    }).catch((e) => BZ.toast(BZ.friendlyError(e), "error")));

  $("room-code").addEventListener("input", (event) => {
    event.target.value = BZ.cleanCode(event.target.value);
  });

  $("join-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const code = BZ.cleanCode($("room-code").value);
    if (code.length !== 6) return BZ.toast("Room codes have 6 characters", "error");
    BZ.busy(event.target.querySelector("button"), "Joining room…", async () => {
      await BZ.rpc("join_room", { p_code: code });
      openRoom(code);
    }).catch((e) => BZ.toast(BZ.friendlyError(e), "error"));
  });

  $("logout").addEventListener("click", (event) =>
    BZ.busy(event.currentTarget, "Logging out…", async () => {
      await sb.auth.signOut();
      location.replace("index.html");
    }));
})();
