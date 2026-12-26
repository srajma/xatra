// Both maps embed this controller. Change the plate only after its images
// decode, keeping the previous map interactive throughout the switch.
const atlasTheme = (() => {
  const sources = ["data:image/webp;base64,@@RELIEF@@", "@@NIGHT@@", "@@PRINT@@", "@@DETAIL@@"];
  const root = document.documentElement;
  const button = document.createElement("button");
  button.id = "theme";
  button.type = "button";
  button.setAttribute("aria-label", "Dark mode");
  const moon = "M21 13A9 9 0 1 1 11 3A7 7 0 0 0 21 13Z";
  const sun = "M17 12A5 5 0 1 1 7 12A5 5 0 1 1 17 12 M12 2V4 M12 20V22 M2 12H4 M20 12H22 M5 5L6.5 6.5 M17.5 17.5L19 19 M5 19L6.5 17.5 M17.5 6.5L19 5";
  let dark = false, print = false, image, detail;
  try {
    dark = !!sources[1] && localStorage.getItem("xatra-theme") === "dark";
    print = !!sources[2] && localStorage.getItem("xatra-style") === "print";
  } catch {} // Local files and private browsing may not have storage.

  async function decode(src) {
    if (!src) return null;
    const tile = new Image();
    tile.src = src;
    await tile.decode();
    return tile;
  }

  async function load(night, printed) {
    if (!image || !printed || !print) {
      [image, detail] = await Promise.all([
        decode(sources[printed ? 2 : Number(night)]),
        printed && sources[3] ? decode(sources[3]) : null,
      ]);
    }
    dark = night;
    print = printed;
    root.classList.toggle("dark", dark);
    root.dataset.style = print ? "print" : "relief";
    for (const style of document.querySelectorAll("#relief-style, #print-style"))
      style.media = style.id === root.dataset.style + "-style" ? "all" : "not all";
    button.setAttribute("aria-pressed", String(dark));
    button.title = dark ? "Switch to light mode" : "Switch to dark mode";
    button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="' +
      (dark ? sun : moon) + '"/></svg>';
  }

  return {
    ready: load(dark, print),
    get image() { return image; },
    get detail() { return detail; },
    get dark() { return dark; },
    get print() { return print; },
    flat: false, // the map has a projection of its own
    get aspect() { return print && !this.flat ? Math.cos(24 * Math.PI / 180) : 1; },
    picker() {
      if (!sources[2]) return "";
      return '<label class="map-style"><span>Theme</span><select id="map-style" aria-label="Map theme">' +
        '<option value="relief"' + (print ? '' : ' selected') + '>Relief</option>' +
        '<option value="print"' + (print ? ' selected' : '') + '>Print</option></select></label>';
    },
    mount(draw) {
      async function change(night, printed) {
        const picker = document.getElementById("map-style");
        if (button.hasAttribute("aria-busy")) return;
        button.setAttribute("aria-busy", "true");
        if (picker) picker.disabled = true;
        const previous = print;
        try {
          await load(night, printed);
          draw(previous !== print);
          try {
            localStorage.setItem("xatra-theme", dark ? "dark" : "light");
            localStorage.setItem("xatra-style", root.dataset.style);
          } catch {}
        } finally {
          button.removeAttribute("aria-busy");
          const current = document.getElementById("map-style");
          if (current) {
            current.disabled = false;
            current.value = root.dataset.style;
          }
        }
      }
      if (sources[1]) {
        document.querySelector(".bar").append(button);
        button.onclick = () => change(!dark, print);
      }
      document.addEventListener("change", (e) => {
        if (e.target.id === "map-style") change(dark, e.target.value === "print");
      });
    },
  };
})();
const themed = (day, night) => atlasTheme.dark ? night : day;
