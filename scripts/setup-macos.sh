#!/usr/bin/env bash
set -euo pipefail

# Idempotent developer bootstrap for DrawTool on Apple Silicon macOS (aarch64-apple-darwin).
# Usage:
#   ./scripts/setup-macos.sh            # install deps, build engine + frontend, run checks
#   ./scripts/setup-macos.sh --launch   # also launch `cargo tauri dev`

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LAUNCH_APP=0
for arg in "$@"; do
  case "$arg" in
    --launch) LAUNCH_APP=1 ;;
    *)
      echo "Unknown flag: $arg" >&2
      echo "Usage: $0 [--launch]" >&2
      exit 1
      ;;
  esac
done

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Warning: setup-macos.sh is designed for macOS Apple Silicon (detected $(uname -s))."
fi

if [[ "$(uname -s)" == "Darwin" && "$(uname -m)" != "arm64" ]]; then
  echo "Warning: expected Apple Silicon (arm64), detected $(uname -m)."
fi

# 1. Xcode Command Line Tools
if [[ "$(uname -s)" == "Darwin" ]] && ! xcode-select -p >/dev/null 2>&1; then
  echo "Xcode Command Line Tools missing. Triggering installation..."
  xcode-select --install || true
  echo "Re-run ./scripts/setup-macos.sh after Xcode Command Line Tools finish installing."
  exit 1
fi

# 2. Homebrew + C++/Frontend dependencies (unless DRAWTOOL_USE_VCPKG=1)
if [[ "${DRAWTOOL_USE_VCPKG:-0}" != "1" ]]; then
  if ! command -v brew >/dev/null 2>&1; then
    echo "Error: Homebrew is required on macOS (https://brew.sh/) unless DRAWTOOL_USE_VCPKG=1." >&2
    exit 1
  fi
  BREW_PKGS=(opencascade tbb nlohmann-json flatbuffers cmake ninja pnpm)
  for pkg in "${BREW_PKGS[@]}"; do
    if ! brew list --formula "$pkg" >/dev/null 2>&1; then
      echo "Installing Homebrew formula: $pkg"
      brew install "$pkg"
    fi
  done
  PRESET="macos-arm64"
else
  if [[ -z "${VCPKG_ROOT:-}" ]]; then
    echo "Error: DRAWTOOL_USE_VCPKG=1 requires VCPKG_ROOT to be set." >&2
    exit 1
  fi
  PRESET="macos-arm64-vcpkg"
fi

# 3. Rust toolchain + aarch64-apple-darwin target + tauri-cli
if ! command -v rustup >/dev/null 2>&1; then
  echo "Error: rustup is required (https://rustup.rs/)." >&2
  exit 1
fi
rustup target add aarch64-apple-darwin >/dev/null 2>&1 || true

if ! cargo tauri --version >/dev/null 2>&1; then
  echo "Installing tauri-cli v2..."
  cargo install tauri-cli --version "^2.0.0" --locked
fi

# 4. Build & test native C++20/OCCT engine
echo "Configuring and building /engine with preset: $PRESET"
cmake --preset "$PRESET" -S "$ROOT_DIR/engine"
cmake --build "$ROOT_DIR/engine/build/$PRESET" --parallel
ctest --test-dir "$ROOT_DIR/engine/build/$PRESET" --output-on-failure

# 5. Stage Tauri sidecar binary + runtime dylibs
mkdir -p "$ROOT_DIR/src-tauri/binaries" "$ROOT_DIR/src-tauri/resources/libs"
SIDECAR_DST="$ROOT_DIR/src-tauri/binaries/cad-engine-aarch64-apple-darwin"
cp -f "$ROOT_DIR/engine/build/$PRESET/cad-engine" "$SIDECAR_DST"
chmod +x "$SIDECAR_DST"
"$ROOT_DIR/scripts/bundle-sidecar-libs.sh" "$SIDECAR_DST" "$ROOT_DIR/src-tauri/resources/libs"

# 6. Install & verify frontend
pnpm --dir "$ROOT_DIR/frontend" install --allow-build esbuild
pnpm --dir "$ROOT_DIR/frontend" typecheck
pnpm --dir "$ROOT_DIR/frontend" test
pnpm --dir "$ROOT_DIR/frontend" build

# 7. Verify Rust Tauri shell & live sidecar IPC test
cargo test --manifest-path "$ROOT_DIR/src-tauri/Cargo.toml"

echo "DrawTool Apple Silicon setup complete."
if [[ "$LAUNCH_APP" -eq 1 ]]; then
  echo "Launching DrawTool via cargo tauri dev..."
  (cd "$ROOT_DIR/src-tauri" && cargo tauri dev)
fi
