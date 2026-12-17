"""Check that site/static/explain.js explains every script exactly as explain.py does.

    python tools/check_explain_js.py [--hexos]

The customiser on each app page re-explains an edited script in the browser
with explain.js, a port of explain.py. This runs both over every app's script
and compares the lines, the highlighting and every box. --hexos also checks
HexOS's own scripts for the HexOS-only apps, fetched from GitHub.

It also checks that the customiser rebuilds each script unchanged when nothing
has been edited, so an untouched script downloads exactly as published.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys

import yaml

import explain
import hexos
from build import highlight
from truenas import ROOT

NODE_SIDE = r"""
const fs = require("fs");
const X = require(process.argv[1] + "/site/static/explain.js");
const C = require(process.argv[1] + "/site/static/customise.js");
const items = JSON.parse(fs.readFileSync(0, "utf8"));
const out = items.map(({ slug, title, notes, script, customisable }) => {
  const { lines, boxes } = X.explain(script, slug, title, notes);
  let rebuilt = null;
  if (customisable) {
    const model = C.readModel(script, slug);
    rebuilt = model ? C.buildScript(script, model, slug) : script;
  }
  return {
    lines: lines.map((l) => l.text),
    html: lines.map((l) => X.highlight(l.text)),
    boxes: boxes.map((b) => [b.path, b.title, b.body, b.start, b.end, b.number, b.tone]),
    rebuilt,
  };
});
process.stdout.write(JSON.stringify(out));
"""


def items(with_hexos: bool) -> list[dict]:
    out = []
    for folder in sorted(p for p in (ROOT / "apps").iterdir() if p.is_dir()):
        meta = yaml.safe_load((folder / "meta.yaml").read_text()) or {}
        out.append({"slug": folder.name, "title": meta.get("title", folder.name), "notes": meta.get("notes") or [],
                    "script": json.loads((folder / "script.json").read_text()), "customisable": True})
    if with_hexos:
        for f in sorted((ROOT / "hexos-only").glob("*.yaml")):
            meta = yaml.safe_load(f.read_text()) or {}
            try:
                script = hexos.official_script(f.stem)
            except (OSError, ValueError) as e:
                print(f"skipped {f.stem}: {e}")
                continue
            out.append({"slug": f.stem, "title": meta.get("title", f.stem), "notes": [], "script": script,
                        "customisable": False})
    return out


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--hexos", action="store_true", help="also check HexOS's own scripts (needs network)")
    args = parser.parse_args()

    todo = items(args.hexos)
    result = subprocess.run(["node", "-e", NODE_SIDE, str(ROOT)], input=json.dumps(todo),
                            capture_output=True, text=True, check=False)
    if result.returncode:
        print(result.stderr)
        return 1
    js = json.loads(result.stdout)

    problems = 0
    for item, got in zip(todo, js):
        lines, boxes = explain.explain(item["script"], item["slug"], item["title"], item["notes"])
        want = {
            "lines": [l.text for l in lines],
            "html": [str(highlight(l.text)) for l in lines],
            "boxes": [[list(b.path), b.title, b.body, b.start, b.end, b.number, b.tone] for b in boxes],
        }
        for key in want:
            if want[key] != got[key]:
                problems += 1
                diff = next(((i, a, b) for i, (a, b) in enumerate(zip(want[key], got[key])) if a != b),
                            (min(len(want[key]), len(got[key])), "(length differs)", ""))
                print(f"{item['slug']}: {key} differ at {diff[0]}\n  python: {diff[1]}\n  js:     {diff[2]}")
        if item["customisable"] and got["rebuilt"] != item["script"]:
            problems += 1
            print(f"{item['slug']}: customiser changes the script when nothing was edited")
    print(f"{len(todo)} scripts compared, {problems} difference(s)")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
