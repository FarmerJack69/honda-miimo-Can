// Fred alert settings dialog (v1, Dec 2026). Add it as a dashboard resource (JavaScript module).
// Opened by any card that fires a DOM event with `fred_notify_settings` in it, e.g. a
// custom:button-card with tap_action: { action: fire-dom-event, fred_notify_settings: {} }.
// Reads and writes these helpers (nothing changes until Save):
//   input_boolean.fred_notify_<who>            "Send me Fred alerts"
//   input_boolean.fred_notify_<who>_iphone     "Send to" this phone
//   input_select.fred_notify_<who>_<category>  Off / On / Critical (Critical: problems only)
// script.fred_notify does the sending.

(() => {
  if (window.__fredNotifyDialog) return;
  window.__fredNotifyDialog = true;

  const PEOPLE = [
    { who: "alex", name: "Alex", device: "Alex's phone" },
    { who: "sam", name: "Sam", device: "Sam's phone" },
  ];
  const PROBLEMS = [
    { key: "lifted", name: "Lifted", sub: "Lift alarm, lid shut" },
    { key: "stuck", name: "Stuck or paused", sub: "Fault, boundary, needs Enter" },
    { key: "lost", name: "Lost contact", sub: "Gone quiet off the dock" },
    { key: "gateway", name: "Gateway", sub: "Stepped aside to stock" },
  ];
  const EVERYDAY = [
    { key: "left", name: "Left the dock", sub: "Off mowing" },
    { key: "docked", name: "Back on the dock", sub: "With time mowed" },
    { key: "plan", name: "Plan changes", sub: "Weather brain hold / free" },
  ];
  const CATS = [...PROBLEMS, ...EVERYDAY];
  const isProblem = (k) => PROBLEMS.some((p) => p.key === k);

  const hass = () => document.querySelector("home-assistant")?.hass;

  const css = `
    :host { all: initial; }
    .backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.55); z-index: 9999;
      display: flex; align-items: center; justify-content: center;
      font-family: var(--ha-font-family-body, Roboto, system-ui, sans-serif); }
    .dlg { background: var(--card-background-color, #1c1c1c); color: var(--primary-text-color, #e1e1e1);
      border: 2px solid var(--primary-color, #03a9f4); border-radius: 14px;
      width: min(560px, calc(100vw - 24px)); max-height: calc(100vh - 32px); overflow-y: auto;
      box-sizing: border-box; padding: 22px 20px 20px; box-shadow: 0 10px 40px rgba(0,0,0,.6); }
    h2 { margin: 0 0 18px; text-align: center; font-size: 20px; font-weight: 600; }
    h3 { margin: 18px 0 10px; font-size: 15px; font-weight: 600; color: var(--secondary-text-color, #aaa); }
    select { width: 100%; box-sizing: border-box; padding: 12px 14px; font-size: 15px;
      background: transparent; color: inherit; border: 1px solid var(--divider-color, #444);
      border-radius: 10px; appearance: none; -webkit-appearance: none;
      background-image: linear-gradient(45deg, transparent 50%, currentColor 50%), linear-gradient(135deg, currentColor 50%, transparent 50%);
      background-position: calc(100% - 20px) 50%, calc(100% - 15px) 50%; background-size: 5px 5px; background-repeat: no-repeat; }
    select option { background: var(--card-background-color, #1c1c1c); color: var(--primary-text-color, #e1e1e1); }
    .row, .tile { display: flex; align-items: center; justify-content: space-between; gap: 10px;
      border: 1px solid var(--divider-color, #444); border-radius: 12px; padding: 12px 14px; box-sizing: border-box; }
    .row { margin-top: 12px; font-size: 16px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .tile { cursor: pointer; user-select: none; -webkit-tap-highlight-color: transparent; }
    .tile .t { font-size: 15px; line-height: 1.2; }
    .tile .s { font-size: 12px; color: var(--secondary-text-color, #aaa); margin-top: 3px; }
    .dim { opacity: .45; pointer-events: none; }
    .sw { flex: none; width: 52px; height: 30px; border-radius: 15px; position: relative;
      background: var(--disabled-color, #555); transition: background .15s; cursor: pointer; }
    .sw::after { content: ""; position: absolute; top: 3px; left: 3px; width: 24px; height: 24px;
      border-radius: 50%; background: #fff; transition: left .15s; }
    .sw.on { background: #30c552; } .sw.on::after { left: 25px; }
    .sw.crit { background: #d63a35; } .sw.crit::after { left: 25px; content: "!"; color: #d63a35;
      font: 700 16px/24px system-ui, sans-serif; text-align: center; }
    .hint { text-align: center; font-size: 13px; color: var(--secondary-text-color, #aaa); margin: 12px 4px 0; line-height: 1.4; }
    .btns { display: flex; justify-content: center; gap: 14px; margin-top: 22px; }
    button { font-size: 16px; padding: 11px 26px; border-radius: 12px; cursor: pointer; background: transparent;
      color: var(--primary-text-color, #e1e1e1); border: 1px solid var(--divider-color, #555); }
    button.save { color: #30c552; border: 2px solid #30c552; }
    button[disabled] { opacity: .5; cursor: default; }
    .err { color: #d63a35; text-align: center; font-size: 13px; margin-top: 10px; }
    @media (max-width: 420px) { .grid { grid-template-columns: 1fr; } }
  `;

  function readPerson(h, who) {
    const st = (id) => h.states[id]?.state;
    const d = {
      on: st(`input_boolean.fred_notify_${who}`) === "on",
      phone: st(`input_boolean.fred_notify_${who}_iphone`) === "on",
      cats: {},
    };
    for (const c of CATS) d.cats[c.key] = st(`input_select.fred_notify_${who}_${c.key}`) || "Off";
    return d;
  }

  function open() {
    const h = hass();
    if (!h) return;
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "open" });
    document.body.appendChild(host);

    const orig = {}, draft = {};
    for (const p of PEOPLE) { orig[p.who] = readPerson(h, p.who); draft[p.who] = JSON.parse(JSON.stringify(orig[p.who])); }
    const uname = (h.user?.name || "").toLowerCase();
    let cur = (PEOPLE.find((p) => uname.startsWith(p.name.toLowerCase())) || PEOPLE[0]).who;
    let busy = false, err = "";

    const close = () => { document.removeEventListener("keydown", onKey); host.remove(); };
    const onKey = (e) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);

    const swClass = (v) => (v === "Critical" ? "sw crit" : v === "On" ? "sw on" : "sw");
    const tile = (c, d) => `
      <div class="tile" data-cat="${c.key}">
        <div><div class="t">${c.name}</div><div class="s">${c.sub}</div></div>
        <div class="${swClass(d.cats[c.key])}"></div>
      </div>`;

    function render() {
      const d = draft[cur];
      const person = PEOPLE.find((p) => p.who === cur);
      root.innerHTML = `<style>${css}</style>
        <div class="backdrop"><div class="dlg" role="dialog" aria-label="Fred alerts">
          <h2>Fred alerts</h2>
          <select id="who">${PEOPLE.map((p) => `<option value="${p.who}" ${p.who === cur ? "selected" : ""}>${p.name}</option>`).join("")}</select>
          <div class="row"><span>Send me Fred alerts</span><div class="${d.on ? "sw on" : "sw"}" id="me"></div></div>
          <div class="${d.on ? "" : "dim"}">
            <h3>Problems</h3>
            <div class="grid">${PROBLEMS.map((c) => tile(c, d)).join("")}</div>
            <h3>Everyday</h3>
            <div class="grid">${EVERYDAY.map((c) => tile(c, d)).join("")}</div>
            <div class="hint">Tap to switch Off, On, Critical (problems only). Red = critical alert (sounds even on silent).<br>Everyday alerts are held back during quiet hours.</div>
            <h3>Send to</h3>
            <div class="grid"><div class="tile" id="phone"><div class="t">${person.device}</div><div class="${d.phone ? "sw on" : "sw"}"></div></div></div>
          </div>
          ${err ? `<div class="err">${err}</div>` : ""}
          <div class="btns"><button id="cancel">Cancel</button><button class="save" id="save" ${busy ? "disabled" : ""}>Save</button></div>
        </div></div>`;

      root.querySelector(".backdrop").addEventListener("click", (e) => { if (e.target.classList.contains("backdrop")) close(); });
      root.getElementById("who").addEventListener("change", (e) => { cur = e.target.value; render(); });
      root.getElementById("me").addEventListener("click", () => { d.on = !d.on; render(); });
      root.getElementById("phone").addEventListener("click", () => { d.phone = !d.phone; render(); });
      root.querySelectorAll(".tile[data-cat]").forEach((el) =>
        el.addEventListener("click", () => {
          const k = el.dataset.cat, v = d.cats[k];
          d.cats[k] = isProblem(k) ? (v === "Off" ? "On" : v === "On" ? "Critical" : "Off") : (v === "On" ? "Off" : "On");
          render();
        })
      );
      root.getElementById("cancel").addEventListener("click", close);
      root.getElementById("save").addEventListener("click", save);
    }

    async function save() {
      const hs = hass();
      busy = true; err = ""; render();
      try {
        const calls = [];
        for (const p of PEOPLE) {
          const o = orig[p.who], d = draft[p.who];
          if (o.on !== d.on) calls.push(["input_boolean", d.on ? "turn_on" : "turn_off", { entity_id: `input_boolean.fred_notify_${p.who}` }]);
          if (o.phone !== d.phone) calls.push(["input_boolean", d.phone ? "turn_on" : "turn_off", { entity_id: `input_boolean.fred_notify_${p.who}_iphone` }]);
          for (const c of CATS) if (o.cats[c.key] !== d.cats[c.key])
            calls.push(["input_select", "select_option", { entity_id: `input_select.fred_notify_${p.who}_${c.key}`, option: d.cats[c.key] }]);
        }
        for (const [dom, svc, data] of calls) await hs.callService(dom, svc, data);
        close();
      } catch (e) {
        busy = false; err = "Couldn't save: " + (e?.message || e); render();
      }
    }

    render();
  }

  window.addEventListener("ll-custom", (ev) => {
    if (ev.detail && Object.prototype.hasOwnProperty.call(ev.detail, "fred_notify_settings")) open();
  });
  window.fredNotifySettings = open;
})();
