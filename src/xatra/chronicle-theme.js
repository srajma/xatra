// Embedded in the same script as the player in both portable and hosted maps.
const atlasTheme = (() => {
  const sources = ["data:image/webp;base64,@@RELIEF@@", "@@NIGHT@@"];
  const key = "xatra-theme";
  const button = document.createElement("button");
  button.id = "theme";
  button.type = "button";
  button.setAttribute("aria-label", "Dark mode");
  const moon = "M21 13A9 9 0 1 1 11 3A7 7 0 0 0 21 13Z";
  const sun = "M17 12A5 5 0 1 1 7 12A5 5 0 1 1 17 12 M12 2V4 M12 20V22 M2 12H4 M20 12H22 M5 5L6.5 6.5 M17.5 17.5L19 19 M5 19L6.5 17.5 M17.5 6.5L19 5";
  let dark = false, image;
  try {
    dark = !!sources[1] && localStorage.getItem(key) === "dark";
  } catch {} // Local files and private browsing may not have storage.

  async function load(next) {
    // Decode before switching so panning and playback can keep drawing.
    const relief = new Image();
    relief.src = sources[Number(next)];
    await relief.decode();
    image = relief;
    dark = next;
    document.documentElement.classList.toggle("dark", dark);
    button.setAttribute("aria-pressed", String(dark));
    button.title = dark ? "Switch to light mode" : "Switch to dark mode";
    button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="' +
      (dark ? sun : moon) + '"/></svg>';
  }

  return {
    ready: load(dark),
    get image() { return image; },
    get dark() { return dark; },
    mount(draw) {
      if (!sources[1]) return;
      document.querySelector(".bar").append(button);
      button.onclick = async () => {
        if (button.hasAttribute("aria-busy")) return;
        button.setAttribute("aria-busy", "true");
        try {
          await load(!dark);
          draw();
          try { localStorage.setItem(key, dark ? "dark" : "light"); } catch {}
        } finally {
          button.removeAttribute("aria-busy");
        }
      };
    },
  };
})();
const themed = (day, night) => atlasTheme.dark ? night : day;
