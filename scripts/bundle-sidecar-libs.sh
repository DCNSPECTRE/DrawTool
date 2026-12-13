#!/usr/bin/env bash
set -euo pipefail

# Stages non-system OCCT / oneTBB dynamic libraries alongside DrawTool's Tauri resources
# and rewrites macOS Mach-O load paths + ad-hoc signatures for standalone Apple Silicon distribution.

if [[ $# -lt 2 ]]; then
  echo "Usage: $0 <sidecar-binary-path> <output-libs-dir>" >&2
  exit 1
fi

SIDECAR_BIN="$1"
LIBS_DIR="$2"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "bundle-sidecar-libs.sh: skipping macOS dylib staging on $(uname -s)"
  exit 0
fi

if [[ ! -f "$SIDECAR_BIN" ]]; then
  echo "Error: sidecar binary not found at $SIDECAR_BIN" >&2
  exit 1
fi

mkdir -p "$LIBS_DIR"
touch "$LIBS_DIR/.keep"

python3 - "$SIDECAR_BIN" "$LIBS_DIR" <<'PY'
from collections import deque
import glob
import os
import re
import shutil
import stat
import subprocess
import sys

sidecar_bin = os.path.abspath(sys.argv[1])
libs_dir = os.path.abspath(sys.argv[2])
sidecar_dir = os.path.dirname(sidecar_bin)


def run_out(cmd):
    return subprocess.check_output(cmd, text=True, stderr=subprocess.DEVNULL)


def is_apple_system_lib(dep: str) -> bool:
    return dep.startswith("/System/") or dep.startswith("/usr/lib/")


def parse_otool_deps(macho_path: str):
    lines = run_out(["otool", "-L", macho_path]).splitlines()
    deps = []
    for line in lines[1:]:
        s = line.strip()
        if not s:
            continue
        m = re.match(r"^(.+?)\s+\(compatibility version", s)
        dep = m.group(1) if m else s.split()[0]
        deps.append(dep)
    return deps


def parse_rpaths(macho_path: str, loader_dir: str):
    lines = run_out(["otool", "-l", macho_path]).splitlines()
    rpaths = []
    in_rpath = False
    for line in lines:
        s = line.strip()
        if s == "cmd LC_RPATH":
            in_rpath = True
            continue
        if in_rpath and s.startswith("cmd "):
            in_rpath = False
        if in_rpath and s.startswith("path "):
            m = re.match(r"^path\s+(.+?)\s+\(offset\s+\d+\)$", s)
            if m:
                rp = m.group(1)
                rp = rp.replace("@loader_path", loader_dir)
                rp = rp.replace("@executable_path", sidecar_dir)
                rpaths.append(rp)
            in_rpath = False
    return rpaths


fallback_dirs = [sidecar_dir, libs_dir, "/opt/homebrew/lib", "/usr/local/lib"]
fallback_dirs.extend(sorted(glob.glob("/opt/homebrew/opt/*/lib")))
fallback_dirs.extend(sorted(glob.glob("/usr/local/opt/*/lib")))
fallback_dirs = [d for d in dict.fromkeys(fallback_dirs) if os.path.isdir(d)]

sidecar_rpaths = parse_rpaths(sidecar_bin, sidecar_dir)


def resolve_dep(dep: str, orig_dir: str, orig_rpaths):
    if dep.startswith("/"):
        return dep if os.path.isfile(dep) else None
    if dep.startswith("@loader_path/"):
        rel = dep[len("@loader_path/"):]
        cand = os.path.join(orig_dir, rel)
        return cand if os.path.isfile(cand) else None
    if dep.startswith("@executable_path/"):
        rel = dep[len("@executable_path/"):]
        cand = os.path.join(sidecar_dir, rel)
        return cand if os.path.isfile(cand) else None
    if dep.startswith("@rpath/"):
        rel = dep[len("@rpath/"):]
        base = os.path.basename(rel)
        search_dirs = list(dict.fromkeys(orig_rpaths + sidecar_rpaths + [orig_dir] + fallback_dirs))
        for d in search_dirs:
            for name in (rel, base):
                cand = os.path.join(d, name)
                if os.path.isfile(cand):
                    return cand
        return None
    return dep if os.path.isfile(dep) else None


queue = deque([(sidecar_bin, sidecar_bin)])
visited = set()
staged = {}  # base -> dest_path
rewrites = {}  # target_path -> list of (old_dep, new_dep)

while queue:
    target_path, orig_path = queue.popleft()
    if target_path in visited:
        continue
    visited.add(target_path)

    orig_dir = os.path.dirname(orig_path)
    orig_rpaths = parse_rpaths(orig_path, orig_dir)
    target_base = os.path.basename(target_path)
    target_rewrites = rewrites.setdefault(target_path, [])

    for dep in parse_otool_deps(orig_path):
        if is_apple_system_lib(dep):
            continue
        dep_base = os.path.basename(dep)
        if target_path != sidecar_bin and dep_base == target_base:
            continue

        resolved = resolve_dep(dep, orig_dir, orig_rpaths)
        if not resolved:
            print(
                f"ERROR: Could not resolve Mach-O dependency '{dep}' referenced by '{orig_path}'",
                file=sys.stderr,
            )
            sys.exit(1)

        real_src = os.path.realpath(resolved)
        dest_path = os.path.join(libs_dir, dep_base)
        if dep_base not in staged:
            shutil.copy2(real_src, dest_path)
            os.chmod(dest_path, stat.S_IRWXU | stat.S_IRGRP | stat.S_IXGRP | stat.S_IROTH | stat.S_IXOTH)
            staged[dep_base] = dest_path
            queue.append((dest_path, real_src))

        new_dep = f"@rpath/{dep_base}" if target_path == sidecar_bin else f"@loader_path/{dep_base}"
        if dep != new_dep:
            target_rewrites.append((dep, new_dep))

# Rewrite staged dylibs first and re-sign
for base, dylib_path in sorted(staged.items()):
    subprocess.run(["install_name_tool", "-id", f"@rpath/{base}", dylib_path], check=True)
    for old_dep, new_dep in rewrites.get(dylib_path, []):
        subprocess.run(["install_name_tool", "-change", old_dep, new_dep, dylib_path], check=True)
    subprocess.run(["codesign", "--force", "--sign", "-", dylib_path], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

# Add RPATHs + rewrite sidecar dependencies and re-sign
os.chmod(sidecar_bin, stat.S_IRWXU | stat.S_IRGRP | stat.S_IXGRP | stat.S_IROTH | stat.S_IXOTH)
for rpath in (
    "@executable_path/../Resources/libs",
    "@executable_path/../Resources/resources/libs",
    "@executable_path/resources/libs",
    "@executable_path/../resources/libs",
):
    subprocess.run(["install_name_tool", "-add_rpath", rpath, sidecar_bin], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

for old_dep, new_dep in rewrites.get(sidecar_bin, []):
    subprocess.run(["install_name_tool", "-change", old_dep, new_dep, sidecar_bin], check=True)

subprocess.run(["codesign", "--force", "--sign", "-", sidecar_bin], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print(f"Staged {len(staged)} runtime dylibs into {libs_dir}")
PY

# Verify sidecar launches cleanly with zero external DYLD_* overrides
env -u DYLD_LIBRARY_PATH -u DYLD_FALLBACK_LIBRARY_PATH "$SIDECAR_BIN" --ping
