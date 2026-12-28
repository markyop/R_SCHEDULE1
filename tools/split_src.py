"""Split the raw game folder into 16 MiB pieces spread over 2 repos; writes manifest.json + join_src.py in each."""
import os, sys, json
SRC, OUT = sys.argv[1], sys.argv[2]
P = 16 * 1024 * 1024
files = []
for r, _, fs in os.walk(SRC):
    for f in sorted(fs):
        full = os.path.join(r, f)
        files.append((os.path.relpath(full, SRC).replace("\\", "/"), os.path.getsize(full)))
files.sort()
total = sum(s for _, s in files)
npieces = sum((s + P - 1) // P if s else 1 for _, s in files)
half = npieces // 2
manifest = {"piece_size": P, "repos": ["R_SCHEDULE1_SRC1", "R_SCHEDULE1_SRC2"], "files": []}
idx = 0
for rel, size in files:
    n = (size + P - 1) // P if size else 1
    entry = {"path": rel, "size": size, "pieces": []}
    with open(os.path.join(SRC, rel), "rb") as fh:
        for _ in range(n):
            repo = 0 if idx < half else 1
            name = "p%05d.bin" % idx
            d = os.path.join(OUT, manifest["repos"][repo], "data")
            os.makedirs(d, exist_ok=True)
            with open(os.path.join(d, name), "wb") as o:
                o.write(fh.read(P))
            entry["pieces"].append([repo, name])
            idx += 1
    manifest["files"].append(entry)
    print(rel, n, flush=True)
JOIN = '''"""Rebuild the game folder. Put both repos side by side (R_SCHEDULE1_SRC1, R_SCHEDULE1_SRC2), run: python join_src.py <out_dir>"""
import os, sys, json
here = os.path.dirname(os.path.abspath(__file__)); root = os.path.dirname(here)
m = json.load(open(os.path.join(here, "manifest.json")))
out = sys.argv[1]
for e in m["files"]:
    dst = os.path.join(out, e["path"]); os.makedirs(os.path.dirname(dst), exist_ok=True)
    with open(dst, "wb") as o:
        for repo, name in e["pieces"]:
            o.write(open(os.path.join(root, m["repos"][repo], "data", name), "rb").read())
    assert os.path.getsize(dst) == e["size"], e["path"]
print("ok")
'''
for r in manifest["repos"]:
    os.makedirs(os.path.join(OUT, r), exist_ok=True)
    json.dump(manifest, open(os.path.join(OUT, r, "manifest.json"), "w"))
    open(os.path.join(OUT, r, "join_src.py"), "w").write(JOIN)
print("pieces", idx, "total", total)
