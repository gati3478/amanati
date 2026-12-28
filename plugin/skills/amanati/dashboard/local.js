// local.js — `dash` as far as the page uses it, for the dashboard written as one local file
// (scripts/dashboard/dashboard-page.ts). The claude.ai page type brings its own; this one has every dataset
// at once, from the export inlined beside it, so it knows no loading, no failure and no filter.
window.localDash = (answer, colors) => {
  const loaders = {};
  const calcs = {};
  const draws = [];
  const listeners = [];
  // Status, a filing and a refresh rewrite this file: shown again, the page reads it again, and
  // the page itself keeps its place. No timer, so a tab left in the background costs nothing.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      location.reload();
    }
  });
  const data = (id) => {
    if (calcs[id]) {
      return { status: "ok", data: calcs[id].fn(...calcs[id].inputs.map((input) => data(input).data)) };
    }

    return loaders[id] ? { status: "ok", data: loaders[id].fn({ answer }).data } : { status: "missing", data: [] };
  };

  window.dash = {
    colors,
    data,
    loader: (id, how) => { loaders[id] = how; },
    calc: (id, how) => { calcs[id] = how; },
    onData: (fn) => { listeners.push(fn); },
    draw: (name, fn) => { draws.push([name, fn]); },
    // What the type does once the scripts have run: the listeners, then each drawing not under `hidden`.
    run() {
      try {
        listeners.forEach((fn) => fn());
        for (const [name, fn] of draws) {
          document.querySelectorAll(`[data-draw="${name}"]`).forEach((el) => {
            if (!el.closest("[hidden]")) {
              fn(el);
            }
          });
        }
      } catch (e) {
        const said = document.createElement("p");
        said.id = "dash-error";
        said.textContent = `This page could not be drawn: ${e}`;
        document.body.prepend(said);
      }
    },
  };
};
