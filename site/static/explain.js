// Turn an install script into numbered, plain-language explanation boxes.
//
// A line-for-line port of tools/explain.py (plus the highlighter in
// tools/build.py), so the customiser can explain an edited script in the
// browser exactly as the site explains the original. tools/check_explain_js.py
// runs both over every script and fails if they ever disagree, so change the
// two together.
(function (root) {
  "use strict";

  const INLINE_WIDTH = 72;

  // --- Python-flavoured helpers ----------------------------------------------

  const isDict = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const truthy = (v) =>
    !(v === undefined || v === null || v === false || v === 0 || v === "" ||
      (Array.isArray(v) && !v.length) || (isDict(v) && !Object.keys(v).length));
  const or = (v, fallback) => (truthy(v) ? v : fallback);
  const get = (obj, key, fallback) => (isDict(obj) && key in obj ? obj[key] : fallback);
  const clen = (s) => Array.from(s).length; // Python counts code points

  function pyStr(v) {
    if (v === undefined || v === null) return "None";
    if (v === true) return "True";
    if (v === false) return "False";
    if (Array.isArray(v)) return "[" + v.map(pyRepr).join(", ") + "]";
    if (isDict(v)) return "{" + Object.entries(v).map(([k, x]) => `${pyRepr(k)}: ${pyRepr(x)}`).join(", ") + "}";
    return String(v);
  }
  function pyRepr(v) {
    if (typeof v === "string") return v.includes("'") && !v.includes('"') ? `"${v}"` : `'${v.replace(/'/g, "\\'")}'`;
    return pyStr(v);
  }

  function jsonStr(s) {
    // json.dumps(..., ensure_ascii=False): escapes only quotes, backslashes and control characters.
    return '"' + s.replace(/[\\"\u0000-\u001f]/g, (c) => ({
      '"': '\\"', "\\": "\\\\", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t",
    })[c] || "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")) + '"';
  }

  function compact(v) {
    if (v === null || v === undefined) return "null";
    if (typeof v === "string") return jsonStr(v);
    if (typeof v === "boolean" || typeof v === "number") return String(v);
    if (Array.isArray(v)) return "[" + v.map(compact).join(", ") + "]";
    return "{" + Object.entries(v).map(([k, x]) => `${jsonStr(k)}: ${compact(x)}`).join(", ") + "}";
  }

  // --- pretty printer ----------------------------------------------------------

  function render(script) {
    const lines = [];
    function emit(value, path, indent, prefix, comma) {
      const pad = "  ".repeat(indent);
      const c = compact(value);
      const container = Array.isArray(value) || isDict(value);
      if (!container || !truthy(value) || (path.length && clen(pad) + clen(prefix) + clen(c) <= INLINE_WIDTH)) {
        lines.push({ text: `${pad}${prefix}${c}${comma}`, path, inline: true });
        return;
      }
      const [opening, closing] = isDict(value) ? ["{", "}"] : ["[", "]"];
      lines.push({ text: `${pad}${prefix}${opening}`, path, inline: false });
      const items = isDict(value) ? Object.entries(value) : value.map((v, i) => [i, v]);
      items.forEach(([k, v], i) => {
        const childPrefix = isDict(value) ? `${jsonStr(k)}: ` : "";
        emit(v, path.concat([k]), indent + 1, childPrefix, i < items.length - 1 ? "," : "");
      });
      lines.push({ text: `${pad}${closing}${comma}`, path, inline: false });
    }
    emit(script, [], 0, "", "");
    return lines;
  }

  function strToPath(s) {
    const parts = [];
    for (const m of s.matchAll(/([^.\[\]]+)|\[(\d+)\]/g)) parts.push(m[2] !== undefined ? +m[2] : m[1]);
    return parts;
  }

  const startsWith = (path, prefix) => prefix.length <= path.length && prefix.every((p, i) => path[i] === p);

  function attach(boxes, lines) {
    const placed = [];
    for (const box of boxes) {
      const hits = [];
      lines.forEach((line, i) => {
        if (startsWith(line.path, box.path) || (line.inline && startsWith(box.path, line.path))) hits.push(i + 1);
      });
      if (!hits.length) continue;
      box.start = hits[0];
      box.end = hits[hits.length - 1];
      placed.push(box);
    }
    placed.sort((a, b) => a.start - b.start || b.end - a.end);
    placed.forEach((b, i) => (b.number = i + 1));
    return placed;
  }

  // --- plain-language helpers --------------------------------------------------

  const LOCATIONS = {
    ApplicationsPerformance: ["App storage (fast)", "HexOS's fast app location — usually your SSD"],
    ApplicationsCapacity: ["App storage (large)", "HexOS's big app location — usually your hard drives"],
    Downloads: ["Downloads", "your shared Downloads folder"],
    Documents: ["Documents", "your shared Documents folder"],
    Media: ["Media", "your shared Media folder"],
    Photos: ["Photos", "your shared Photos folder"],
    Music: ["Music", "your shared Music folder"],
    Movies: ["Movies", "your shared Movies folder"],
    Shows: ["Shows", "your shared Shows folder"],
    Videos: ["Videos", "your shared Videos folder"],
    VirtualizationPerformance: ["VM storage (fast)", "HexOS's fast virtual machine location"],
    VirtualizationCapacity: ["VM storage (large)", "HexOS's big virtual machine location"],
    InstallMedia: ["Install media", "where HexOS keeps installer images"],
    VirtualDisks: ["Virtual disks", "where HexOS keeps virtual machine disks"],
  };

  const STORAGE_MEANING = {
    data: "the app's main data",
    config: "the app's settings",
    postgres_data: "the app's database",
    mariadb_data: "the app's database",
    db: "the app's database",
    database: "the app's database",
    logs: "the app's log files",
    log: "the app's log files",
    cache: "temporary cache files",
    transcode: "temporary video conversion files",
    transcodes: "temporary video conversion files",
    uploads: "files you upload",
    backups: "backups the app makes",
    plugins: "add-ons and plugins",
    library: "your library",
    media: "your media",
  };

  const locName = (l) => (LOCATIONS[l] || [l])[0];
  const meaningOf = (key) => STORAGE_MEANING[key] || `the app's “${key.replace(/_/g, " ")}” files`;

  function friendlyPath(raw) {
    let text = raw.replace(/\$LOCATION\(([^)]+)\)/g, (_, l) => locName(l));
    text = text.replace(/\$INSTANCE\(([^)]+)\)/g, "$1");
    return text.split("/").filter(Boolean).join(" › ");
  }

  function hostPathInner(value) {
    const m = /^\$HOST_PATH\((.*)\)$/.exec(value);
    return m ? m[1] : null;
  }

  function describeSpec(spec) {
    if (spec === "GPU") return "a graphics card (recommended)";
    const m = /^(\d+)(MBRAM|GBRAM|MB|GB|CORE)$/.exec(spec);
    if (!m) return pyStr(spec);
    const [, n, unit] = m;
    return {
      CORE: `${n} CPU core${n !== "1" ? "s" : ""}`,
      MB: `about ${n} MB of free space`,
      GB: `about ${n} GB of free space`,
      MBRAM: `${n} MB of memory`,
      GBRAM: `${n} GB of memory`,
    }[unit];
  }

  function describeMemory(value) {
    if (Number.isInteger(value)) return `${value} MB of memory`;
    const m = /^\$MEMORY\(\s*(\d+)%\s*,\s*(\d+)\s*\)$/.exec(pyStr(value));
    if (m) {
      const [, pct, cap] = m;
      const capTxt = +cap % 1024 === 0 ? `${Math.floor(+cap / 1024)} GB` : `${cap} MB`;
      return `${pct}% of your server's memory, but never more than ${capTxt}`;
    }
    return pyStr(value);
  }

  function describeCpus(value) {
    const m = /^\$CPUS\(\s*(\d+)%\s*,\s*(\d+)\s*\)$/.exec(pyStr(value));
    if (m) return `${m[1]}% of your server's processor, but never more than ${m[2]} cores`;
    return `${pyStr(value)} CPU core${value !== 1 ? "s" : ""}`;
  }

  function describePort(value) {
    const m = /^\$PORT\((\d+)\)$/.exec(pyStr(value));
    return m ? m[1] : pyStr(value);
  }

  const join = (items) => (items.length === 1 ? items[0] : items.slice(0, -1).join(", ") + " and " + items[items.length - 1]);
  const capitalize = (s) => (s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : s);

  // --- box rules ---------------------------------------------------------------

  function boxesFor(script, slug, title) {
    const boxes = [];
    const add = (path, t, body, tone) => boxes.push({ path, title: t, body, tone: tone || "info" });

    add(["version"], "Script format",
      `Tells HexOS this is a version ${pyStr(get(script, "version"))} install script, so it knows how to read the rest.`);

    const listing = or(get(script, "metadata"), {});
    if (truthy(listing)) {
      add(["metadata"], "How it appears in HexOS",
        `The name, description, icon and screenshots HexOS shows for ${pyStr(get(listing, "name", title))} in its app list.`);
    }

    const meta = or(get(script, "script"), {});
    if (truthy(meta)) {
      add(["script"], "Script revision",
        `This copy of the script is revision ${pyStr(get(meta, "version", "?"))}. ` +
        (truthy(get(meta, "changeLog")) ? `Latest change: “${pyStr(meta.changeLog)}”.` : ""));
    }

    const questions = or(get(script, "installation_questions"), []);
    if (truthy(questions)) {
      const asked = questions.map((q) => pyStr(get(q, "question", get(q, "key"))));
      add(["installation_questions"], "Questions you'll be asked",
        `Before installing, HexOS will ask you for: ${join(asked)}. ` +
        "Your answers are slotted into the settings further down wherever you see $QUESTION(...).", "warning");
    }

    const req = or(get(script, "requirements"), {});
    if (truthy(get(req, "locations"))) {
      add(["requirements", "locations"], "Storage locations it needs",
        `The app uses these HexOS storage locations: ${join(req.locations.map(locName))}. ` +
        "If one isn't set up yet, HexOS will ask you to pick a place for it.", "storage");
    }
    if (truthy(get(req, "specifications"))) {
      add(["requirements", "specifications"], "Minimum hardware",
        `Recommended minimum: ${join(req.specifications.map(describeSpec))}.`);
    }
    if (truthy(get(req, "permissions"))) {
      add(["requirements", "permissions"], "Permission to use your folders",
        "Allows the app to read and write files inside the storage locations listed above — and nowhere else.");
    }
    if (truthy(get(req, "ports"))) {
      const ports = req.ports.map(pyStr);
      add(["requirements", "ports"], "Network ports",
        `The app needs port${ports.length > 1 ? "s" : ""} ${join(ports)} to be free on your server. ` +
        "A port is like an apartment number for your server's address.", "network");
    }
    if (truthy(get(req, "game_port"))) {
      add(["requirements", "game_port"], `Game port: ${pyStr(req.game_port)}`,
        `Players connect to your server's address on port ${pyStr(req.game_port)}. ` +
        "HexOS shows this address on the app's card so you can share it.", "network");
    }
    if (get(req, "instances") === "many") {
      add(["requirements", "instances"], "You can install more than one copy",
        "Each copy gets its own folders and its own ports. Wherever the script says $INSTANCE(...), " +
        "HexOS fills in that copy's name, and $PORT(...) becomes the next free port.");
    }

    const dirs = or(get(script, "ensure_directories_exists"), []);
    if (truthy(dirs)) {
      const made = dirs.filter((d) => isDict(d) && pyStr(get(d, "path", "")).includes("/")).map((d) => friendlyPath(d.path));
      const snap = dirs.some((d) => isDict(d) && truthy(get(d, "snapshot")));
      const owned = dirs.some((d) => isDict(d) && truthy(get(d, "owner")));
      let body = "Creates the folders the app needs before it starts";
      body += made.length ? `: ${join(made)}.` : ".";
      if (owned) body += " Some folders are handed to a specific system user so the app is allowed to write to them.";
      if (snap) body += " Folders marked “snapshot” are included in HexOS snapshots, so you can roll them back.";
      add(["ensure_directories_exists"], "Folders created on install", body, "storage");
    }

    const values = or(get(script, "app_values"), {});
    const image = or(get(values, "image"), {});
    if (truthy(get(image, "repository"))) {
      const tag = pyStr(get(image, "tag", "")).split("@")[0];
      add(["app_values", "image"], "The app itself",
        `Downloads and runs the ${pyStr(image.repository)} container${tag ? `, version ${tag}` : ""}. ` +
        "The long code after the version pins the exact build, so every install gets the same one.");
    }
    if (get(values, "restart_policy") === "unless-stopped") {
      add(["app_values", "restart_policy"], "Restarts on its own",
        "If the app crashes or your server reboots, it starts again by itself, unless you stopped it.");
    }
    const envs = or(get(values, "envs"), []);
    if (Array.isArray(envs) && envs.length) {
      const asked = envs.filter((e) => pyStr(get(e, "value")).includes("$QUESTION")).map((e) => pyStr(e.name));
      const fixed = envs.filter((e) => !pyStr(get(e, "value")).includes("$QUESTION")).map((e) => pyStr(e.name));
      let body = "Settings handed to the app when it starts.";
      if (asked.length) body += ` From your answers: ${join(asked)}.`;
      if (fixed.length) body += ` Set by the script: ${join(fixed)}.`;
      add(["app_values", "envs"], "App settings", body, asked.length ? "warning" : "info");
    }
    const vports = or(get(values, "ports"), []);
    if (Array.isArray(vports)) {
      vports.forEach((p, i) => {
        if (isDict(p) && "port_number" in p) {
          const port = describePort(p.port_number), proto = pyStr(get(p, "protocol", "tcp")).toUpperCase();
          add(["app_values", "ports", i], `Port ${port} (${proto})`,
            `Opens port ${port} for ${proto} traffic so it can be reached from your network.`, "network");
        }
      });
    }
    if (Array.isArray(get(values, "storage"))) {
      values.storage.forEach((item, i) => {
        const host = isDict(item) ? get(or(get(item, "host_path_config"), {}), "path") : undefined;
        if (truthy(host)) {
          const trimmed = host.replace(/\/+$/, "").split("/");
          add(["app_values", "storage", i], `Folder: ${trimmed[trimmed.length - 1]}`,
            `Saves files to ${friendlyPath(host)} on your server, which the app sees as ${pyStr(get(item, "mount_path"))}.`,
            "storage");
        }
      });
    }

    for (const key of ["portals", "x-portals"]) {
      or(get(values, key), []).forEach((p, i) => {
        if (isDict(p) && truthy(get(p, "port"))) {
          const name = pyStr(get(p, "name", "Web UI"));
          add(["app_values", key, i], `Card link: ${name}`,
            `Adds a link called “${name}” to the app's card in HexOS. It opens port ${describePort(p.port)} ` +
            "in your browser.", "network");
        }
      });
    }

    const services = or(get(values, "services"), {});
    for (const [name, svc] of Object.entries(services)) {
      if (!isDict(svc)) continue;
      const img = pyStr(get(svc, "image", "")).split("@")[0];
      const env = or(get(svc, "environment"), {});
      const envItems = isDict(env) ? Object.entries(env) : [];
      const asked = envItems.filter(([, v]) => pyStr(v).includes("$QUESTION")).map(([k]) => k);
      const secret = envItems.filter(([, v]) => pyStr(v).startsWith("$RANDOM_STRING")).map(([k]) => k);
      const ports = or(get(svc, "ports"), [])
        .filter((p) => isDict(p) && truthy(get(p, "published")))
        .map((p) => `${describePort(get(p, "published"))}${get(p, "protocol") === "udp" ? " (UDP)" : ""}`);
      const folders = or(get(svc, "volumes"), []).filter((v) => pyStr(v).includes("$LOCATION"))
        .map((v) => friendlyPath(pyStr(v).split(":")[0]));
      const limits = or(get(or(get(or(get(svc, "deploy"), {}), "resources"), {}), "limits"), {});
      let body = img ? `Runs the ${img} container.` : "One of the containers that make up the app.";
      if (asked.length) body += ` It uses your answers for ${join(asked)}.`;
      if (secret.length) body += ` HexOS makes up a random ${join(secret)} for it.`;
      if (ports.length) body += ` It opens port${ports.length > 1 ? "s" : ""} ${join(ports)}.`;
      if (folders.length) body += ` It saves files to ${join(folders)}.`;
      if (truthy(limits)) {
        const parts = "cpus" in limits ? [describeCpus(limits.cpus)] : [];
        if ("memory" in limits) parts.push(describeMemory(limits.memory));
        body += ` It can use at most ${join(parts)}.`;
      }
      if (truthy(get(svc, "depends_on"))) {
        body += ` It starts after ${join(Array.isArray(svc.depends_on) ? svc.depends_on.map(pyStr) : Object.keys(svc.depends_on))}.`;
      }
      add(["app_values", "services", name], `Part of the app: ${name}`, body, asked.length ? "warning" : "info");
    }

    const skip = new Set(["storage", "network", "resources", "run_as", "image", "envs", "ports",
      "portals", "x-portals", "services"]);
    for (const [group, answers] of Object.entries(values)) {
      if (skip.has(group)) continue;
      if (isDict(answers)) {
        for (const [key, value] of Object.entries(answers)) boxes.push(...settingBoxes([group, key], key, value, title));
      }
    }

    const storage = isDict(get(values, "storage")) ? values.storage : {};
    for (const [key, value] of Object.entries(storage)) {
      if (key === "additional_storage" && Array.isArray(value)) {
        const mounts = [];
        for (const v of value) {
          const m = /^\$MOUNTED_HOST_PATH\((.*),\s*(\S+)\)$/.exec(pyStr(v));
          if (m) mounts.push(`${friendlyPath(m[1])} appears inside the app as ${m[2]}`);
        }
        if (mounts.length) {
          add(["app_values", "storage", key], "Your shared folders",
            `Gives the app access to your existing files: ${join(mounts)}.`, "storage");
        }
        continue;
      }
      const inner = hostPathInner(pyStr(value));
      const meaning = meaningOf(key);
      const body = inner !== null ? `Where ${meaning} is saved on your server: ${friendlyPath(inner)}.` : `Sets where ${meaning} is kept.`;
      add(["app_values", "storage", key], `Where ${meaning} is saved`, body, "storage");
    }

    const network = or(get(values, "network"), {});
    for (const [key, value] of Object.entries(network)) {
      if (isDict(value) && "port_number" in value) {
        const port = pyStr(value.port_number);
        const label = key.split("_port").join("").replace(/_/g, " ");
        let body = `Publishes the app's ${label} port as ${port}.`;
        if (["web_port", "webui_port", "http_port"].includes(key)) {
          body = `The app's web page is published on port ${port}. ` +
            "You don't need to remember it — clicking the app's card in HexOS takes you there.";
        }
        add(["app_values", "network", key], `${capitalize(label)} port: ${port}`, body, "network");
      } else if (key === "certificate_id") {
        add(["app_values", "network", key], "HTTPS certificate",
          "Uses HexOS's built-in certificate so the app can be opened over https.", "network");
      } else if (key === "host_network") {
        add(["app_values", "network", key], "Shares the server's network",
          "The app uses your server's network directly instead of its own private one — " +
          "needed for apps that discover devices on your home network.", "network");
      }
    }

    const resources = or(get(values, "resources"), {});
    const limits = or(get(resources, "limits"), {});
    if (truthy(limits)) {
      const parts = [];
      if ("cpus" in limits) parts.push(describeCpus(limits.cpus));
      if ("memory" in limits) parts.push(describeMemory(limits.memory));
      add(["app_values", "resources", "limits"], "Resource limits",
        `Caps how much of your server the app can use: ${join(parts)}. ` +
        "This keeps one busy app from slowing everything else down.");
    }
    if (truthy(get(resources, "gpus"))) {
      add(["app_values", "resources", "gpus"], "Graphics card access",
        "If your server has a supported graphics card, HexOS shares it with the app " +
        "(useful for video conversion or AI features).");
    }

    const hooks = or(get(script, "hooks"), []);
    const buttons = hooks.filter((h) => or(get(h, "events"), []).includes("userAction"));
    if (buttons.length) {
      hooks.forEach((h, i) => {
        if (buttons.includes(h)) {
          const t = pyStr(get(h, "title", get(h, "id")));
          add(["hooks", i], `Card button: ${t}`,
            `Adds a “${t}” button to the app's card in HexOS. ${pyStr(get(h, "description", ""))}`.trim());
        }
      });
    }
    const automatic = hooks.filter((h) => !buttons.includes(h));
    if (automatic.length) {
      add(["hooks"], "Automatic setup steps",
        "After installing, HexOS runs extra setup steps for you: " +
        join(automatic.map((h) => pyStr(or(get(h, "description"), or(get(h, "title"), get(h, "id", "setup")))))) + ".");
    }

    or(get(script, "widgets"), []).forEach((w, i) => {
      const every = truthy(get(w, "refresh")) ? ` It refreshes every ${pyStr(w.refresh)} seconds.` : "";
      add(["widgets", i], `Card widget: ${pyStr(get(w, "title", get(w, "id")))}`,
        `Shows live information on the app's card in HexOS. ${pyStr(get(w, "description", ""))}${every}`.trim());
    });

    return boxes;
  }

  function settingBoxes(tail, key, value, title) {
    const path = ["app_values"].concat(tail);
    const label = key.replace(/_/g, " ");
    if (isDict(value)) {
      const out = [];
      for (const [k, v] of Object.entries(value)) out.push(...settingBoxes(tail.concat([k]), k, v, title));
      return out;
    }
    const text = pyStr(value);
    if (text.startsWith("$RANDOM_STRING")) {
      return [{ path, title: `Auto-generated ${label}`, tone: "info",
        body: `HexOS makes up a long random ${label} during install. It's only used inside ${title}, so you never need to know it.` }];
    }
    const m = /^\$QUESTION\((.+)\)$/.exec(text);
    if (m) {
      return [{ path, title: `Your answer: ${label}`, tone: "warning",
        body: `Filled in with what you typed for “${m[1].replace(/_/g, " ")}” when you installed.` }];
    }
    if (text.includes("$SERVER_LAN_IP")) {
      return [{ path, title: `Your server's address (${label})`, tone: "network",
        body: `Automatically set to your server's address on your home network (${text.split("$SERVER_LAN_IP").join("your-server-ip")}).` }];
    }
    return [{ path, title: `Setting: ${label}`, body: `Sets ${label} to ${compact(value)}.`, tone: "info" }];
  }

  function explain(script, slug, title, notes) {
    const lines = render(script);
    let boxes = boxesFor(script, slug, title);
    for (const note of notes || []) {
      const path = strToPath(note.path);
      boxes = boxes.filter((b) => !(b.path.length === path.length && startsWith(b.path, path)));
      boxes.push({ path, title: note.title, body: note.text, tone: note.tone || "info" });
    }
    return { lines, boxes: attach(boxes, lines) };
  }

  // --- syntax highlighting (tools/build.py: highlight) --------------------------

  const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" })[c]);

  function highlight(text) {
    const token = /(?<key>"(?:[^"\\]|\\.)*"(?=\s*:))|(?<str>"(?:[^"\\]|\\.)*")|(?<num>-?\d+(?:\.\d+)?)|(?<lit>\btrue\b|\bfalse\b|\bnull\b)/g;
    let out = "", pos = 0;
    for (const m of text.matchAll(token)) {
      out += escapeHtml(text.slice(pos, m.index));
      const kind = Object.keys(m.groups).find((k) => m.groups[k] !== undefined);
      let value = escapeHtml(m[0]);
      if (kind === "str") value = value.replace(/(\$[A-Z_]{3,})/g, '<span class="t-macro">$1</span>');
      out += `<span class="t-${kind}">${value}</span>`;
      pos = m.index + m[0].length;
    }
    return out + escapeHtml(text.slice(pos));
  }

  // --- install-time checks (tools/validate.py: check) ---------------------------

  const KNOWN_LOCATIONS = new Set(Object.keys(LOCATIONS));
  const CALL_MACROS = new Set(["IF", "QUESTION", "MEMORY", "RANDOM_STRING", "HOST_PATH", "MOUNTED_HOST_PATH", "LOCATION",
    "APP_INSTALLED", "GPU_CONFIG"]);
  const BARE_MACROS = new Set(["SERVER_LAN_IP", "SERVER_HOST_ID"]);
  const QUESTION_TYPES = new Set(["text", "number", "select", "boolean", "password"]);

  function validate(script) {
    const errors = [];
    if (![4, 5, 6].includes(script.version)) errors.push("version must be 4, 5 or 6");
    const raw = JSON.stringify(script);
    for (const m of raw.matchAll(/\$([A-Z_]{3,})/g)) {
      const name = m[1], called = raw[m.index + m[0].length] === "(";
      if (called && !CALL_MACROS.has(name)) errors.push(`unknown macro $${name}()`);
      else if (!called && !BARE_MACROS.has(name)) {
        errors.push(CALL_MACROS.has(name) ? `$${name} needs an argument list` : `unknown macro $${name}`);
      }
    }
    const used = new Set();
    for (const m of raw.matchAll(/\$LOCATION\(([^)]+)\)/g)) {
      const l = m[1].trim();
      used.add(l);
      if (!KNOWN_LOCATIONS.has(l)) errors.push(`$LOCATION(${m[1]}) is not a known location`);
    }
    const keys = new Set();
    for (const q of script.installation_questions || []) {
      if (!QUESTION_TYPES.has(q.type)) errors.push(`question ${q.key}: unknown type`);
      if (q.type === "select" && !truthy(q.options)) errors.push(`question ${q.key}: select needs options`);
      keys.add(q.key);
    }
    for (const hook of script.hooks || []) {
      for (const inp of hook.inputs || []) if (inp.type === "question") keys.add((inp.question || {}).key);
    }
    for (const m of raw.matchAll(/\$QUESTION\(([^)]+)\)/g)) {
      if (!keys.has(m[1].trim())) errors.push(`$QUESTION(${m[1]}) has no matching installation question`);
    }
    const req = script.requirements || {};
    const listed = new Set(req.locations || []);
    const missing = [...used].filter((l) => !listed.has(l)).sort();
    if (missing.length) errors.push(`requirements.locations is missing ${missing.join(", ")}`);
    for (const spec of req.specifications || []) {
      if (!/^(\d+)(MBRAM|GBRAM|MB|GB|CORE)$|^GPU$/.test(String(spec))) errors.push(`specification ${spec} is malformed`);
    }
    for (const perm of req.permissions || []) if (perm !== "READ_WRITE_LOCATIONS") errors.push(`unknown permission ${perm}`);
    for (const d of script.ensure_directories_exists || []) {
      if (!isDict(d) || !("path" in d)) errors.push("ensure_directories_exists entries must be objects with a path");
    }
    return errors;
  }

  const api = { render, explain, highlight, validate, friendlyPath, meaningOf, locName, LOCATIONS, compact };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.HexyExplain = api;
})(typeof window !== "undefined" ? window : globalThis);
