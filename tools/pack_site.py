"""Schedule I: gzip the build's wasm parts into site/, write wasm_parts.json and startup_parts.json, copy game.js (run from the game folder)."""
import os, gzip, json, hashlib, shutil
W, S = 'build/web', 'site'
os.makedirs(S, exist_ok=True)
parts = []
for i in range(1000):
    n = f'game.wasm.{i}'
    if not os.path.exists(f'{W}/{n}'): break
    raw = open(f'{W}/{n}', 'rb').read()
    gz = gzip.compress(raw, 6, mtime=0)
    open(f'{S}/{n}.gz', 'wb').write(gz)
    parts.append({"raw": n, "gzip": n + '.gz', "rawBytes": len(raw), "gzipBytes": len(gz), "revision": hashlib.sha256(raw).hexdigest()[:16]})
json.dump(parts, open('wasm_parts.json', 'w'))
sizes = {f: os.path.getsize(f'{W}/data/{f}') for f in os.listdir(f'{W}/data') if f != 'index.txt'}
tot = sum(sizes.values())
# the launch list: the parts the game's boot plan (bootplan.menu.txt, recorded with ?record=1 up to the main menu) reads before its menu; the rest streams as it plays
def launch_parts(plan_file):
    lines = open(f'{W}/data/index.txt', encoding='utf-8').read().split('\n')
    part_size, block = int(lines[0].split(' ')[2]), 1 << 20
    files = []
    for l in lines[1:]:
        if l:
            size, _, flags, path, *rest = l.split('\t'); files.append((int(size), flags, rest[0] if rest else ''))
    def layout(f):
        size, flags, blocks = f
        if flags != '2':
            per = part_size // block
            return [b // per for b in range(max(1, -(-size // block)))]
        part = used = 0; out = []
        for x in blocks.split(','):
            n = int(x, 16)
            if used and used + n > part_size: part += 1; used = 0
            out.append(part); used += n
        return out
    need = {}
    for r in open(plan_file).read().split('\n')[1].split(','):
        if not r: continue
        fid, b0, n = map(int, r.split(':')); L = layout(files[fid])
        for b in range(b0, min(len(L), b0 + n)):
            nm = str(fid) if L[b] == 0 else f'{fid}.{L[b]}'
            need[nm] = sizes[nm]
    return need
launch = launch_parts('bootplan.menu.txt') if os.path.exists('bootplan.menu.txt') else sizes
json.dump({"total": sum(launch.values()), "all": tot, "parts": launch}, open('startup_parts.json', 'w'))
shutil.copyfile(f'{W}/game.js', f'{S}/game.js')
print(len(parts), 'code parts', tot >> 20, 'MB data,', len(launch), 'parts', sum(launch.values()) >> 20, 'MB in the launch list')
