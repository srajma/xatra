    // Seconds left on the map clock, including partial fast-forward windows.
    function secondsLeft(D, year, speed) {
      const years = (a, b) => b - a - (a < 0 && b > 0 ? 1 : 0);
      // Count only the calendar here, excluding any music after the last year.
      const end = D.musicEnd ?? D.end;
      let seconds = Math.max(0, years(Math.min(year, end), end)) / speed;
      for (const [a, b, rate] of D.pace || []) {
        const left = years(Math.max(year, a), Math.min(b, end));
        if (rate < speed && left > 0) seconds += left * (1 / rate - 1 / speed);
      }
      // The long ages before the recorded years: so many years to a tick.
      for (const [a, b, step] of D.stretch || []) {
        const left = b - Math.max(year, a);
        if (left > 0) seconds += (left / step - left) / speed;
      }
      for (const [a, b, ms] of D.fastForward || []) {
        if (year >= b) continue;
        const left = years(Math.max(year, a), b);
        seconds += left * (ms / 1000 / years(a, b) - 1 / speed);
      }
      return seconds;
    }

    function soundtrack(tracks, D, articleUrl, landmarks, sceneMs) {
      const speeds = Object.keys(tracks).map(Number);
      if (!speeds.length) return;
      const tail = D.musicTail ?? 0;
      const button = $("music");
      const audio = document.createElement("audio");
      document.body.append(audio);
      let enabled = true, failed = false, remaining, duration, edit;
      try {
        enabled = localStorage.getItem("xatra-music") !== "off";
      } catch {}
      function paint() {
        const on = enabled && !failed;
        button.setAttribute("aria-pressed", String(on));
        button.title = failed ? "Retry music" : on ? "Mute music" : "Enable music";
        button.innerHTML = icon("M3 9H7L12 5V19L7 15H3Z " + (on
          ? "M16 9Q19 12 16 15 M19 6Q25 12 19 18"
          : "M16 10L21 15 M21 10L16 15"));
      }
      button.hidden = false;
      paint();

      // Count back from the last map cue even on long Tours and 1 y/s
      // runs. Tour holds can share a year.
      const holds = landmarks.filter(e => e.year <= (D.musicEnd ?? D.end)).map(e => sceneMs(e) / 1000);
      for (let i = holds.length - 2; i >= 0; i--) holds[i] += holds[i + 1];
      let sceneIndex, since;
      function sync(force) {
        const left = Math.max(0, remaining()) + tail;
        audio.loop = left > duration;
        const cue = (duration - left % duration) % duration;
        if (force || (left > 0 && Math.abs(audio.currentTime - cue) > 1.25))
          audio.currentTime = cue;
      }
      audio.ontimeupdate = () => {
        if (remaining && !audio.paused && !audio.seeking) sync(false);
      };
      function unavailable(error) {
        if (error.name === "AbortError" || !remaining || !enabled) return;
        failed = true;
        paint();
      }
      // Basic static servers may ignore Range. Chromium then reports
      // [0, 0] as seekable forever. Only there, seek inside a local blob.
      audio.onloadedmetadata = async () => {
        const src = audio.currentSrc;
        if (!src.startsWith("http") || !audio.seekable.length || audio.seekable.end(0)) return;
        const speed = edit;
        try {
          const response = await fetch(src, { cache: "no-store" });
          if (!response.ok) throw Error("Music unavailable");
          const blob = await response.blob();
          if (audio.src !== src) return;
          tracks[speed] = URL.createObjectURL(blob);
          audio.src = tracks[speed];
          start();
        } catch (error) {
          if (audio.src === src) unavailable(error);
        }
      };
      function start() {
        if (!remaining || !enabled) return;
        if (remaining() <= 0) return audio.pause();
        // The site prefixes the article archive with its map directory.
        if (audio.dataset.speed !== String(edit) || audio.error) {
          const src = tracks[edit];
          audio.src = /^(data|blob):/.test(src) ? src :
            new URL(src, new URL(articleUrl, document.baseURI)).href;
          audio.dataset.speed = edit;
        }
        sync(true);
        audio.play().catch(unavailable);
      }
      button.onclick = () => {
        enabled = failed || !enabled;
        failed = false;
        try {
          localStorage.setItem("xatra-music", enabled ? "on" : "off");
        } catch {}
        paint();
        if (enabled) start();
        else if (audio.onended) audio.onended();
        else audio.pause();
        button.blur();
      };
      return {
        scene(i) {
          sceneIndex = i;
          since = performance.now();
        },
        play(mode, year) {
          edit = tracks[mode] ? Number(mode) : Math.min(...speeds);
          duration = secondsLeft(D, D.start, edit) + tail;
          remaining = mode === "tour"
            ? () => (holds[sceneIndex] ?? 0) - (performance.now() - since) / 1000
            : () => secondsLeft(D, year(), Number(mode));
          failed = false;
          paint();
          start();
        },
        finish(done) {
          if (!tail || audio.paused || failed || audio.error) return done();
          // Stop clock corrections while the final map stays on screen.
          remaining = null;
          audio.loop = false;
          audio.onended = audio.onerror = done;
        },
        pause() {
          audio.onended = audio.onerror = null;
          remaining = null;
          audio.pause();
        },
      };
    }
