#!/usr/bin/env bash
# Isolated owner verification, never checkout/reset the working tree.
set -Eeuo pipefail
export LC_ALL=C.UTF-8
candidate="${1:?pass exact candidate commit}"
[[ "$candidate" =~ ^[a-f0-9]{40}$ ]] || { echo INVALID_CANDIDATE; exit 1; }
repo="$(git rev-parse --show-toplevel)"
manifest_path=docs/roadmap/candidates/ad6-5c4-app-composition-2026-12-05/MANIFEST.json
git -C "$repo" cat-file -e "$candidate^{commit}"
tmp="$(mktemp -d /tmp/reflect-c1-app-composition.XXXXXXXX)"
src="$tmp/source"
logs="$tmp/logs"
mkdir -p "$src" "$logs"
snapshot() {
  git -C "$repo" rev-parse HEAD
  git -C "$repo" status --porcelain=v1 -z | sha256sum
  git -C "$repo" diff --no-ext-diff --binary | sha256sum
  git -C "$repo" diff --cached --no-ext-diff --binary | sha256sum
  python3 - "$repo" <<'PY'
import hashlib,os,subprocess,sys
repo=sys.argv[1]
h=hashlib.sha256()
paths=subprocess.check_output(["git","-C",repo,"ls-files","--others","--exclude-standard","-z"]).split(b"\0")
for p in sorted(filter(None,paths)):
    h.update(p+b"\0")
    path=os.path.join(os.fsencode(repo),p)
    if os.path.islink(path):
        h.update(b"L"+os.readlink(path))
    elif os.path.isfile(path):
        h.update(b"F")
        with open(path,"rb") as f:
            for chunk in iter(lambda:f.read(1024*1024),b""): h.update(chunk)
    else: h.update(b"M")
    h.update(b"\0")
print(h.hexdigest())
PY
}
before="$(snapshot)"
finish() {
  rc=$?
  trap - EXIT
  if after="$(snapshot)" && [[ "$before" == "$after" ]]; then
    echo "POSTFLIGHT_PASS original worktree unchanged"
  else
    echo "POSTFLIGHT_FAIL original worktree state differs"
    rc=1
  fi
  printf 'Source: %s\nLogs: %s\n' "$src" "$logs"
  if [[ "$rc" == 0 ]]; then echo C1_APP_COMPOSITION_PASS; else echo C1_APP_COMPOSITION_FAIL; fi
  exit "$rc"
}
trap finish EXIT
git -C "$repo" show "$candidate:$manifest_path" > "$tmp/MANIFEST.json"
base="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["base"])' "$tmp/MANIFEST.json")"
git -C "$repo" cat-file -e "$base^{commit}"
printf 'BASE=%s\nCANDIDATE=%s\n' "$base" "$candidate"
node --version
npm --version
git -C "$repo" archive "$base" | tar -xf - -C "$src"
python3 - "$repo" "$candidate" "$tmp/MANIFEST.json" "$src" <<'PY'
import hashlib,json,pathlib,subprocess,sys
repo,commit,mp,root=sys.argv[1:]
m=json.load(open(mp)); root=pathlib.Path(root)
def blob(data): return hashlib.sha1(b"blob "+str(len(data)).encode()+b"\0"+data).hexdigest()
def path(p):
    q=pathlib.PurePosixPath(p)
    if q.is_absolute() or ".." in q.parts: raise SystemExit("UNSAFE_PATH")
    return root.joinpath(*q.parts)
for row in m["files"]+m["unchanged"]:
    p=path(row["path"])
    if row["base"] is None:
        if p.exists() or p.is_symlink(): raise SystemExit("EXPECTED_ABSENT "+row["path"])
    elif not p.is_file() or blob(p.read_bytes())!=row["base"]:
        raise SystemExit("BASE_HASH_MISMATCH "+row["path"])
print("BASELINE_HASHES_MATCH",sum(r["base"] is not None for r in m["files"]+m["unchanged"]))
print("EXPECTED_ABSENT_PATHS_MATCH",sum(r["base"] is None for r in m["files"]))
for row in m["files"]:
    raw=subprocess.check_output(["git","-C",repo,"show",commit+":"+row["artifact"]])
    if blob(raw)!=row["candidate"]: raise SystemExit("CANDIDATE_HASH_MISMATCH "+row["path"])
    p=path(row["path"]); p.parent.mkdir(parents=True,exist_ok=True); p.write_bytes(raw)
    if blob(p.read_bytes())!=row["candidate"]: raise SystemExit("APPLIED_HASH_MISMATCH "+row["path"])
print("CANDIDATE_HASHES_MATCH",len(m["files"]))
PY
cd "$src"
npm ci --prefer-offline --no-audit --no-fund 2>&1 | tee "$logs/npm-ci.log"
mapfile -t suites < <(python3 -c 'import json,sys; print("\n".join(json.load(open(sys.argv[1]))["tests"]))' "$tmp/MANIFEST.json")
CI=1 NO_COLOR=1 ./node_modules/.bin/vitest run --reporter=default "${suites[@]}" 2>&1 | tee "$logs/vitest.log"
python3 - "$tmp/MANIFEST.json" "$logs/vitest.log" <<'PY'
import json,re,sys
m=json.load(open(sys.argv[1])); s=open(sys.argv[2],encoding="utf-8",errors="replace").read()
s=re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]","",s)
expected=m["expectedTestCount"]
match=re.search(r"(?m)^\s*Tests\s+(\d+)\s+passed\s+\((\d+)\)\s*$",s)
if not match or tuple(map(int,match.groups()))!=(expected,expected):
    raise SystemExit("EXPECTED_TEST_COUNT_MISMATCH")
f=re.search(r"(?m)^\s*Test Files\s+(\d+)\s+passed\s+\((\d+)\)\s*$",s)
if not f or tuple(map(int,f.groups()))!=(len(m["tests"]),len(m["tests"])):
    raise SystemExit("EXPECTED_SUITE_COUNT_MISMATCH")
for name,count in zip(m["tests"],m["expectedPerSuite"]):
    if not re.search(r"(?m)^.*"+re.escape(name)+r"\s*\("+str(count)+r"\s+tests?\)",s):
        raise SystemExit("EXPECTED_PER_SUITE_MISMATCH "+name)
print("EXPECTED_TEST_COUNT_MATCH",expected)
print("EXPECTED_PER_SUITE_MATCH",len(m["tests"]))
PY
