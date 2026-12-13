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

is_system_lib() {
  local lib="$1"
  case "$lib" in
    /System/*|/usr/lib/*|@executable_path/*|@loader_path/*|@rpath/*)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

# Iteratively discover non-system dylibs using a plain queue file (macOS ships Bash 3.2)
QUEUE_FILE="$(mktemp)"
SEEN_FILE="$(mktemp)"
trap 'rm -f "$QUEUE_FILE" "$SEEN_FILE"' EXIT

echo "$SIDECAR_BIN" >> "$QUEUE_FILE"

while IFS= read -r target; do
  [[ -z "$target" ]] && continue
  if grep -Fxq "$target" "$SEEN_FILE"; then
    continue
  fi
  echo "$target" >> "$SEEN_FILE"

  while IFS= read -r dep; do
    dep_path="$(echo "$dep" | awk '{print $1}')"
    [[ -z "$dep_path" ]] && continue
    if is_system_lib "$dep_path"; then
      continue
    fi
    if [[ -f "$dep_path" ]]; then
      base="$(basename "$dep_path")"
      dest="$LIBS_DIR/$base"
      if [[ ! -f "$dest" ]]; then
        cp -f "$dep_path" "$dest"
        chmod 755 "$dest"
      fi
      echo "$dest" >> "$QUEUE_FILE"
    fi
  done < <(otool -L "$target" | tail -n +2)
done < "$QUEUE_FILE"

# Rewrite load commands and re-sign all staged dylibs and sidecar
for dylib in "$LIBS_DIR"/*.dylib; do
  [[ -e "$dylib" ]] || continue
  base="$(basename "$dylib")"
  install_name_tool -id "@rpath/$base" "$dylib" || true
  while IFS= read -r dep; do
    dep_path="$(echo "$dep" | awk '{print $1}')"
    [[ -z "$dep_path" ]] && continue
    if ! is_system_lib "$dep_path"; then
      dep_base="$(basename "$dep_path")"
      install_name_tool -change "$dep_path" "@loader_path/$dep_base" "$dylib" || true
    fi
  done < <(otool -L "$dylib" | tail -n +2)
  codesign --force --sign - "$dylib" >/dev/null 2>&1 || true
done

install_name_tool -add_rpath "@executable_path/../Resources/libs" "$SIDECAR_BIN" 2>/dev/null || true
install_name_tool -add_rpath "@executable_path/../Resources/resources/libs" "$SIDECAR_BIN" 2>/dev/null || true
install_name_tool -add_rpath "@executable_path/resources/libs" "$SIDECAR_BIN" 2>/dev/null || true
install_name_tool -add_rpath "@executable_path/../resources/libs" "$SIDECAR_BIN" 2>/dev/null || true

while IFS= read -r dep; do
  dep_path="$(echo "$dep" | awk '{print $1}')"
  [[ -z "$dep_path" ]] && continue
  if ! is_system_lib "$dep_path"; then
    dep_base="$(basename "$dep_path")"
    install_name_tool -change "$dep_path" "@rpath/$dep_base" "$SIDECAR_BIN" || true
  fi
done < <(otool -L "$SIDECAR_BIN" | tail -n +2)

codesign --force --sign - "$SIDECAR_BIN" >/dev/null 2>&1 || true
echo "Staged $(find "$LIBS_DIR" -maxdepth 1 -name '*.dylib' | wc -l | tr -d ' ') runtime dylibs into $LIBS_DIR"
