// App page: "Customise this script". Lets a visitor move the app's folders,
// add shared folders, change its ports and resource limits, then rebuilds the
// script and its explanation in the browser. Nothing is sent anywhere.
//
// readModel() and buildScript() are pure and also run under Node in
// tools/check_explain_js.py, which checks that an unedited script is rebuilt
// exactly as published.
(function (root) {
  "use strict";

  const FOLDER_LOCATIONS = ["ApplicationsPerformance", "ApplicationsCapacity", "Downloads", "Documents", "Media",
    "Photos", "Music", "Movies", "Shows", "Videos"];
  const APP_LOCATION = /^Applications/;
  const HOST_PATH = /^\$HOST_PATH\(\$LOCATION\((\w+)\)(?:\/([^)]*))?\)$/;
  const MOUNTED = /^\$MOUNTED_HOST_PATH\(\$LOCATION\((\w+)\)(?:\/([^,]*))?,\s*(\S+)\)$/;
  const MEMORY = /^\$MEMORY\(\s*(\d+)%\s*,\s*(\d+)\s*\)$/;
  const SUB = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
  const MOUNT = /^\/[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
  const SYSTEM_DIRS = ["/bin", "/boot", "/dev", "/etc", "/lib", "/lib64", "/proc", "/root", "/run", "/sbin", "/sys",
    "/usr", "/var"];
  const HEXOS_PORTS = { 80: "HexOS's own web page", 443: "HexOS's own web page" };
  const CUSTOMISED_NOTE = " · Customised on hexytemplates.com";

  const isDict = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const clone = (v) => JSON.parse(JSON.stringify(v));

  // --- script <-> model -----------------------------------------------------

  function readModel(script) {
    const values = script.app_values || {};
    const storage = isDict(values.storage) ? values.storage : {};
    const dirs = script.ensure_directories_exists || [];
    const model = { folders: [], fixed: [], extras: [], ports: [], limits: null };

    for (const [key, value] of Object.entries(storage)) {
      if (key === "additional_storage") {
        for (const v of Array.isArray(value) ? value : []) {
          const m = MOUNTED.exec(String(v));
          if (m) model.extras.push({ location: m[1], sub: m[2] || "", mount: m[3] });
          else return null; // something we don't know how to edit: leave the whole script alone
        }
        continue;
      }
      const m = HOST_PATH.exec(String(value));
      if (!m) {
        model.fixed.push(key);
        continue;
      }
      const path = folderPath(m[1], m[2] || "");
      model.folders.push({ key, location: m[1], sub: m[2] || "", entry: dirs.find((d) => d && d.path === path) || null });
    }

    for (const [key, value] of Object.entries(isDict(values.network) ? values.network : {})) {
      if (isDict(value) && Number.isInteger(value.port_number)) model.ports.push({ key, port: value.port_number });
    }

    const limits = ((values.resources || {}).limits) || {};
    const mem = MEMORY.exec(String(limits.memory));
    if (Number.isInteger(limits.cpus) && mem) model.limits = { cpus: limits.cpus, pct: +mem[1], cap: +mem[2] };
    return model;
  }

  const folderPath = (location, sub) => `$LOCATION(${location})${sub ? "/" + sub : ""}`;

  // Rebuild an object with `key` inserted before the first of `before` that it has.
  function insert(obj, key, value, before) {
    if (key in obj) {
      obj[key] = value;
      return obj;
    }
    const out = {};
    let done = false;
    for (const [k, v] of Object.entries(obj)) {
      if (!done && before.includes(k)) {
        out[key] = value;
        done = true;
      }
      out[k] = v;
    }
    if (!done) out[key] = value;
    return out;
  }

  function buildScript(original, model, slug) {
    let s = clone(original);
    let values = s.app_values || {};
    const origDirs = original.ensure_directories_exists || [];

    // Storage values, in their original order, with extra folders last.
    const storage = {};
    const oldStorage = isDict(values.storage) ? values.storage : {};
    for (const key of model.fixed) storage[key] = oldStorage[key];
    const byKey = Object.fromEntries(model.folders.map((f) => [f.key, f]));
    const ordered = {};
    for (const key of Object.keys(oldStorage)) {
      if (key in byKey) ordered[key] = `$HOST_PATH(${folderPath(byKey[key].location, byKey[key].sub)})`;
      else if (key in storage) ordered[key] = storage[key];
    }
    if (model.extras.length) {
      ordered.additional_storage = model.extras.map(
        (e) => `$MOUNTED_HOST_PATH(${folderPath(e.location, e.sub)}, ${e.mount})`);
    }
    if (Object.keys(ordered).length) values = insert(values, "storage", ordered, ["network", "resources"]);
    else delete values.storage;
    if (isDict(values.storage)) values.storage = ordered;

    for (const { key, port } of model.ports) values.network[key].port_number = port;
    if (model.limits) {
      values.resources.limits.cpus = model.limits.cpus;
      values.resources.limits.memory = `$MEMORY(${model.limits.pct}%, ${model.limits.cap})`;
    }
    s = insert(s, "app_values", values, []);

    // Folders to create: each app folder with its owner and snapshot settings,
    // after the location and parent folders above it, top-down.
    const defaultOwner = (origDirs.find((d) => d && d.owner && d.owner.user === "apps") || {}).owner;
    const snapshotIds = new Set(origDirs.filter((d) => d && d.snapshot).map((d) => d.snapshot.id));
    const dirs = [];
    const seen = new Set();
    for (const f of model.folders) {
      if (!f.sub) continue;
      const path = folderPath(f.location, f.sub);
      if (seen.has(path)) continue;
      seen.add(path);
      let entry;
      if (f.entry) {
        const { path: _old, ...rest } = f.entry;
        entry = { path, ...rest };
      } else {
        entry = { path };
        if (APP_LOCATION.test(f.location) && defaultOwner) entry.owner = clone(defaultOwner);
        if (f.location === "ApplicationsPerformance" && !snapshotIds.has(f.key)) {
          entry.snapshot = { id: f.key };
          snapshotIds.add(f.key);
        }
      }
      dirs.push(entry);
    }
    for (const e of model.extras) {
      const path = folderPath(e.location, e.sub);
      if (e.sub && !seen.has(path)) {
        seen.add(path);
        dirs.push({ path });
      }
    }
    const depth = (p) => p.split("/").length;
    dirs.sort((a, b) => depth(a.path) - depth(b.path));

    const locations = [];
    for (const f of model.folders) if (!locations.includes(f.location)) locations.push(f.location);
    for (const e of model.extras) if (!locations.includes(e.location)) locations.push(e.location);
    for (const key of model.fixed) {
      for (const m of String(oldStorage[key]).matchAll(/\$LOCATION\((\w+)\)/g)) {
        if (!locations.includes(m[1])) locations.push(m[1]);
      }
    }

    const parents = [];
    for (const location of locations) {
      const base = folderPath(location, "");
      parents.push(APP_LOCATION.test(location) ? { path: base } : { path: base, network_share: true });
      const added = new Set([base]);
      for (const d of dirs) {
        if (!d.path.startsWith(base + "/")) continue;
        const parts = d.path.slice(base.length + 1).split("/");
        for (let i = 1; i < parts.length; i++) {
          const p = base + "/" + parts.slice(0, i).join("/");
          if (!added.has(p) && !seen.has(p)) parents.push({ path: p });
          added.add(p);
        }
      }
    }
    const allDirs = parents.concat(dirs);
    if (allDirs.length) s = insert(s, "ensure_directories_exists", allDirs, ["app_values"]);
    else delete s.ensure_directories_exists;

    // Requirements follow from the above.
    const req = s.requirements || {};
    req.locations = locations;
    if (locations.length) {
      const reqOrdered = insert(req, "permissions", req.permissions || ["READ_WRITE_LOCATIONS"], ["ports"]);
      s.requirements = reqOrdered;
    } else {
      delete req.permissions;
      s.requirements = req;
    }
    if (model.ports.length) s.requirements.ports = model.ports.map((p) => p.port);

    if (JSON.stringify(s) !== JSON.stringify(original) && s.script) {
      s.script.changeLog = String(s.script.changeLog || "").replace(CUSTOMISED_NOTE, "") + CUSTOMISED_NOTE;
    }
    return s;
  }

  // --- checks on what the visitor typed -----------------------------------------

  function problems(model) {
    const errors = {}, warnings = {};
    const err = (id, msg) => (errors[id] = errors[id] || msg);
    const warn = (id, msg) => (warnings[id] = warnings[id] || msg);
    const X = root.HexyExplain;

    const paths = {};
    model.folders.forEach((f, i) => {
      const id = `folder-${i}`;
      if (!f.sub && APP_LOCATION.test(f.location)) err(id, "Give it a folder name, so the app doesn't fill the whole of app storage.");
      else if (f.sub && (!SUB.test(f.sub) || f.sub.split("/").some((p) => p === "." || p === ".."))) {
        err(id, "Use letters, numbers, dashes, dots and underscores, with / between folders.");
      }
      const path = folderPath(f.location, f.sub);
      if (paths[path] !== undefined) {
        err(id, `This is the same folder as “${X.meaningOf(model.folders[paths[path]].key)}”. Give each one its own folder.`);
      }
      paths[path] = i;
    });
    model.folders.forEach((f, i) => {
      const path = folderPath(f.location, f.sub);
      const outer = model.folders.find((g) => g !== f && path.startsWith(folderPath(g.location, g.sub) + "/"));
      if (outer && !errors[`folder-${i}`]) warn(`folder-${i}`, `This sits inside the folder for ${X.meaningOf(outer.key)}. That works, but the two can get mixed up.`);
    });

    const mounts = {};
    model.extras.forEach((e, i) => {
      const id = `extra-${i}`;
      if (e.sub && (!SUB.test(e.sub) || e.sub.split("/").some((p) => p === "." || p === ".."))) {
        err(id, "Use letters, numbers, dashes, dots and underscores, with / between folders.");
      }
      if (!MOUNT.test(e.mount)) err(id, "The path inside the app must start with / and use letters, numbers, dashes, dots and underscores.");
      else if (SYSTEM_DIRS.some((d) => e.mount === d || e.mount.startsWith(d + "/"))) {
        err(id, `${e.mount} is one of the app's system folders. Pick something like /data or /downloads.`);
      }
      if (mounts[e.mount] !== undefined) err(id, "Two folders can't appear at the same place inside the app.");
      mounts[e.mount] = i;
    });

    const ports = {};
    model.ports.forEach((p, i) => {
      const id = `port-${i}`;
      if (!Number.isInteger(p.port) || p.port < 1 || p.port > 65535) err(id, "Ports are whole numbers from 1 to 65535.");
      else if (HEXOS_PORTS[p.port]) err(id, `Port ${p.port} is taken by ${HEXOS_PORTS[p.port]}.`);
      else if (ports[p.port] !== undefined) err(id, "Each port must be different.");
      else if (p.port < 1024) warn(id, "Ports below 1024 are often reserved. One above 1024 is safer.");
      ports[p.port] = i;
    });

    if (model.limits) {
      const { cpus, pct, cap } = model.limits;
      if (!Number.isInteger(cpus) || cpus < 1 || cpus > 64) err("cpus", "Pick from 1 to 64 cores.");
      if (!Number.isInteger(pct) || pct < 1 || pct > 100) err("pct", "Pick from 1% to 100%.");
      if (!Number.isInteger(cap) || cap < 256) err("cap", "Give it at least 256 MB.");
    }
    return { errors, warnings };
  }

  // --- the panel ----------------------------------------------------------------

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v === null || v === undefined) continue;
      if (k === "class") node.className = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat()) if (c !== null && c !== undefined) node.append(c);
    return node;
  }

  function init() {
    const panel = document.getElementById("customise");
    if (!panel) return;
    const X = root.HexyExplain;
    const slug = panel.dataset.slug, title = panel.dataset.title;
    const notes = JSON.parse(panel.dataset.notes || "[]");
    const raw = document.getElementById("raw");
    const originalText = raw.value;
    const original = JSON.parse(originalText);
    const start = readModel(original);
    // Only offer it for scripts it can rebuild exactly; anything unusual stays as published.
    if (!start || (!start.folders.length && !start.extras.length && !start.ports.length && !start.limits) ||
        JSON.stringify(buildScript(original, start, slug)) !== JSON.stringify(original)) {
      panel.hidden = true;
      return;
    }

    const body = panel.querySelector(".customise-body");
    const status = panel.querySelector(".customise-status");
    const codeTitle = document.querySelector(".code-title");
    const download = document.getElementById("download");
    const copy = document.getElementById("copy");
    const originalTitle = codeTitle.textContent;
    const originalHref = download.getAttribute("href");
    let model = clone(start);
    let blobUrl = null;

    function locationSelect(value, onchange) {
      return el("select", { onchange },
        FOLDER_LOCATIONS.map((l) => el("option", { value: l, selected: l === value }, X.locName(l))));
    }

    function field(id, label, control, preview) {
      return el("div", { class: "cz-row", "data-id": id },
        el("div", { class: "cz-label" }, label),
        el("div", { class: "cz-controls" }, control),
        preview ? el("div", { class: "cz-preview" }, preview) : null,
        el("div", { class: "cz-msg", role: "status" }));
    }

    function draw() {
      body.replaceChildren();

      if (model.folders.length) {
        body.append(el("h3", {}, "Where the app keeps its files"),
          el("p", { class: "muted cz-hint" }, "Pick a HexOS storage location and a folder inside it."));
        model.folders.forEach((f, i) => {
          const meaning = X.meaningOf(f.key);
          body.append(field(`folder-${i}`,
            el("span", {}, meaning[0].toUpperCase() + meaning.slice(1), " ", el("code", {}, f.key)),
            [
              locationSelect(f.location, (e) => { f.location = e.target.value; update(); }),
              el("span", { class: "cz-sep", "aria-hidden": "true" }, "/"),
              el("input", { type: "text", value: f.sub, spellcheck: "false", "aria-label": `Folder for ${meaning}`,
                placeholder: APP_LOCATION.test(f.location) ? `${slug}/${f.key}` : "(the whole folder)",
                oninput: (e) => { f.sub = e.target.value.trim().replace(/^\/+|\/+$/g, ""); update(); } }),
            ],
            X.friendlyPath(folderPath(f.location, f.sub))));
        });
      }

      body.append(el("h3", {}, "Shared folders the app can see"),
        el("p", { class: "muted cz-hint" }, "Give the app access to one of your shared folders, and choose where it shows up inside the app."));
      model.extras.forEach((e, i) => {
        body.append(field(`extra-${i}`, `Shared folder ${i + 1}`, [
          locationSelect(e.location, (ev) => { e.location = ev.target.value; update(true); }),
          el("span", { class: "cz-sep", "aria-hidden": "true" }, "/"),
          el("input", { type: "text", value: e.sub, spellcheck: "false", placeholder: "(the whole folder)",
            "aria-label": "Folder inside it (optional)",
            oninput: (ev) => { e.sub = ev.target.value.trim().replace(/^\/+|\/+$/g, ""); update(); } }),
          el("span", { class: "cz-sep" }, "appears in the app as"),
          el("input", { type: "text", value: e.mount, spellcheck: "false", class: "cz-mount", "aria-label": "Path inside the app",
            oninput: (ev) => { e.mount = ev.target.value.trim(); update(); } }),
          el("button", { type: "button", class: "btn btn-small", "aria-label": `Remove shared folder ${i + 1}`,
            onclick: () => { model.extras.splice(i, 1); update(true); } }, "Remove"),
        ]));
      });
      body.append(el("button", { type: "button", class: "btn btn-small cz-add", onclick: () => {
        const used = new Set(model.extras.map((e) => e.mount));
        const location = ["Media", "Downloads", "Documents", "Photos", "Music", "Videos"]
          .find((l) => !used.has("/" + l.toLowerCase())) || "Media";
        let mount = "/" + location.toLowerCase(), n = 2;
        while (used.has(mount)) mount = `/${location.toLowerCase()}${n++}`;
        model.extras.push({ location, sub: "", mount });
        update(true);
      } }, "+ Add a shared folder"));

      if (model.ports.length) {
        body.append(el("h3", {}, "Ports"),
          el("p", { class: "muted cz-hint" }, "Change a port if another app already uses it."));
        model.ports.forEach((p, i) => {
          const label = p.key.split("_port").join("").replace(/_/g, " ");
          body.append(field(`port-${i}`, el("span", {}, label[0].toUpperCase() + label.slice(1), " port"),
            el("input", { type: "number", min: 1, max: 65535, value: p.port, class: "cz-num", "aria-label": `${label} port`,
              oninput: (e) => { p.port = e.target.value === "" ? NaN : Number(e.target.value); update(); } })));
        });
      }

      if (model.limits) {
        const l = model.limits;
        const caps = [512, 1024, 2048, 4096, 8192, 16384, 32768, 65536];
        if (!caps.includes(l.cap)) caps.push(l.cap);
        caps.sort((a, b) => a - b);
        body.append(el("h3", {}, "How much of your server it can use"));
        body.append(field("cpus", "Processor",
          [el("input", { type: "number", min: 1, max: 64, value: l.cpus, class: "cz-num", "aria-label": "CPU cores",
            oninput: (e) => { l.cpus = Number(e.target.value); update(); } }), el("span", { class: "cz-sep" }, "cores at most")]));
        body.append(field("pct", "Memory",
          [el("input", { type: "number", min: 1, max: 100, value: l.pct, class: "cz-num", "aria-label": "Memory percentage",
            oninput: (e) => { l.pct = Number(e.target.value); update(); } }),
          el("span", { class: "cz-sep" }, "% of your server's memory, but never more than"),
          el("select", { "aria-label": "Memory cap", onchange: (e) => { l.cap = Number(e.target.value); update(); } },
            caps.map((c) => el("option", { value: c, selected: c === l.cap }, c % 1024 ? `${c} MB` : `${c / 1024} GB`)))]));
        body.append(el("div", { class: "cz-row", "data-id": "cap" }, el("div", { class: "cz-msg", role: "status" })));
      }
    }

    function showMessages(found) {
      body.querySelectorAll(".cz-row").forEach((row) => {
        const id = row.dataset.id;
        const msg = row.querySelector(".cz-msg");
        const text = found.errors[id] || found.warnings[id] || "";
        msg.textContent = text;
        row.classList.toggle("cz-error", !!found.errors[id]);
        row.classList.toggle("cz-warn", !found.errors[id] && !!found.warnings[id]);
      });
      model.folders.forEach((f, i) => {
        const row = body.querySelector(`[data-id="folder-${i}"] .cz-preview`);
        if (row) row.textContent = X.friendlyPath(folderPath(f.location, f.sub || (APP_LOCATION.test(f.location) ? "…" : "")));
        const input = body.querySelector(`[data-id="folder-${i}"] input`);
        if (input) input.placeholder = APP_LOCATION.test(f.location) ? `${slug}/${f.key}` : "(the whole folder)";
      });
    }

    function update(redraw) {
      if (redraw) draw();
      const found = problems(model);
      showMessages(found);
      const errorCount = Object.keys(found.errors).length;
      let script = null, checks = [];
      if (!errorCount) {
        script = buildScript(original, model, slug);
        checks = X.validate(script);
      }
      const ok = !errorCount && !checks.length;
      copy.disabled = !ok;
      download.classList.toggle("disabled", !ok);
      download.setAttribute("aria-disabled", ok ? "false" : "true");
      if (!ok) {
        status.className = "customise-status cz-bad";
        status.textContent = errorCount
          ? `Fix the ${errorCount === 1 ? "highlighted setting" : `${errorCount} highlighted settings`} to update the script.`
          : `HexOS would reject this script: ${checks.join("; ")}.`;
        return;
      }
      const changed = JSON.stringify(script) !== JSON.stringify(original);
      status.className = "customise-status" + (changed ? " cz-good" : "");
      status.textContent = changed
        ? "Your script is updated below, with the explanations to match. Copy or download it as usual."
        : "No changes yet. The script below is the original.";
      panel.classList.toggle("is-changed", changed);
      show(changed ? script : null);
    }

    function show(script) {
      let text = originalText, scriptForBoxes = original;
      if (script) {
        scriptForBoxes = script;
        text = X.render(script).map((l) => l.text).join("\n") + "\n";
      }
      raw.value = text;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      blobUrl = script ? URL.createObjectURL(new Blob([text], { type: "application/json" })) : null;
      download.setAttribute("href", blobUrl || originalHref);
      codeTitle.textContent = script ? originalTitle.replace(/\.json$/, "") + " (customised).json" : originalTitle;
      renderExplainer(X.explain(scriptForBoxes, slug, title, notes));
    }

    function renderExplainer({ lines, boxes }) {
      const markers = {};
      for (const b of boxes) (markers[b.start] = markers[b.start] || []).push(b.number);
      document.querySelector("#code code").innerHTML = lines.map((l, i) => {
        const n = i + 1;
        const m = (markers[n] || []).map((b) => `<a class="marker" href="#box-${b}" data-box="${b}" aria-label="Explanation ${b}">${b}</a>`).join("");
        return `<span class="ln" id="L${n}" data-line="${n}"><span class="gutter">${m}<span class="num">${n}</span></span><span class="src">${X.highlight(l.text)}</span>\n</span>`;
      }).join("");
      document.querySelector(".boxes").replaceChildren(...boxes.map((b) =>
        el("li", { class: `box box-${b.tone}`, id: `box-${b.number}`, "data-box": b.number, "data-start": b.start, "data-end": b.end, tabindex: 0 },
          el("span", { class: "box-num", "aria-hidden": "true" }, String(b.number)),
          el("div", {},
            el("h3", {}, b.title),
            el("p", {}, b.body),
            el("p", { class: "box-lines" }, b.end !== b.start ? `Lines ${b.start}–${b.end}` : `Line ${b.start}`)))));
      if (root.HexyApp) root.HexyApp.refresh();
    }

    download.addEventListener("click", (e) => { if (download.classList.contains("disabled")) e.preventDefault(); });
    panel.querySelector(".cz-reset").addEventListener("click", () => { model = clone(start); update(true); });
    panel.hidden = false;
    draw();
    update();
  }

  const api = { readModel, buildScript, problems };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else {
    root.HexyCustomise = api;
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
  }
})(typeof window !== "undefined" ? window : globalThis);
