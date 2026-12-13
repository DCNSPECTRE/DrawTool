# DrawTool

> **Fusion --> Site Drawings**

> **Project Status:** Architecture & specification defined — Phase 1 cross-platform monorepo scaffolding is planned. Directory paths, build presets, and bootstrap scripts documented below reflect the target Phase 1 architecture.

DrawTool is a standalone, cross-platform desktop 2D engineering drawing, facility layout, and CAD drafting application built for **macOS Apple Silicon (`aarch64-apple-darwin`)** and **Windows x64 (`x86_64-pc-windows-msvc`)**. It is designed to ingest massive 3D site and facility assemblies (**1.5 GB to 3.8+ GB**) while preserving component RGB colors and assembly hierarchy, and to provide a complete 60 FPS 2D CAD drafting environment.

---

## Core Capabilities & Performance Targets

- **Massive 3D Assembly Ingestion:** Load 1.5 GB–3.8+ GB facility and site models in **STEP AP214/AP242**, **IGES**, **IFC**, and **glTF/GLB** formats while preserving part names, RGB appearances, layers, and XCAF assembly hierarchy.
- **Instanced Memory Efficiency:** Deduplicate repeated components via OpenCascade XCAF (`TDF_Label` + 4×4 `gp_Trsf` transforms) so multi-GB assemblies remain lean in RAM.
- **Sub-Second Preview & Exact Vector Projection:**
  - **Fast Preview Mode:** Parallel mesh/edge extraction (`BRepMesh_IncrementalMesh`) targeting **< 500 ms** view placement on 3+ GB assemblies.
  - **Exact Vector HLR Mode:** Background multi-threaded `HLRBRep_Algo` / `HLRBRep_PolyAlgo` extracting true 2D lines, arcs, circles, B-splines, hidden dashed lines, silhouettes, and face RGB colors.
- **Fast Project Reopening:** Binary `.edraw` project cache and memory-mapped I/O (`memmap2`) targeting **< 2 seconds** to reopen 1.5–3.8 GB facility models on macOS and Windows.
- **60 FPS 2D Viewport:** GPU-accelerated instanced WebGL2 renderer backed by a spatial R-Tree (`rbush`) for instant hit-testing and geometric snapping across **1,000,000+ projected 2D segments**.
- **Native Vector Export:** Direct C++ export to **DXF**, **vector PDF**, and **SVG** preserving layers, lineweights, blocks, and true RGB colors.

---

## Cross-Platform Architecture

```mermaid
flowchart LR
    Fusion["Autodesk Fusion Add-In (/fusion-addin)"] -->|"STEP AP242 + JSON sidecar / edraw://"| Shell["Tauri v2 Shell (/src-tauri, Rust)"]
    Files["3D Models (STEP, IGES, IFC, glTF/GLB)"] --> Shell
    Shell <-->|"Binary IPC (FlatBuffers / binary frames)"| Engine["Native CAD Kernel (/engine, C++20 + OCCT)"]
    Shell <-->|"memmap2 / SQLite"| Cache[("Binary .edraw Cache")]
    Shell <-->|"Tauri IPC"| Frontend["2D CAD Viewport (/frontend, React + WebGL2 + rbush)"]
    Engine -->|"Native Vector Export"| Exports["DXF / PDF / SVG"]
```

### Tech Stack

| Layer | Planned Directory | Stack | Key Responsibilities |
| :--- | :--- | :--- | :--- |
| **Desktop Shell & IPC** | `/src-tauri` | **Tauri v2 (Rust)** | OS-native webviews (`WKWebView` on macOS, `WebView2` on Windows), target-triple sidecar lifecycle (`bundle.externalBin`), memory-mapped I/O (`memmap2`), SQLite / binary `.edraw` project cache, zero-copy binary IPC. |
| **Native CAD Kernel** | `/engine` | **C++20 + OCCT 7.8/8.0+ + CMake** | Self-contained native sidecar binary (`cad-engine`), multi-threaded execution (`std::execution` / TBB / OpenMP), `STEPCAFControl_Reader` + `TDocStd_Document("MDTV-XCAF")`, dual-mode projection (`BRepMesh_IncrementalMesh` + `HLRBRep_Algo`/`HLRBRep_PolyAlgo`), native DXF (`dxflib` or `libdxfrw`) / PDF / SVG export. |
| **2D CAD Viewport & UI** | `/frontend` | **React + TypeScript + Vite + WebGL2** | Custom instanced WebGL2 (`#version 300 es`) vector renderer for macOS Metal-backed ANGLE & Windows DirectX-backed ANGLE parity, Spatial R-Tree (`rbush`) hit-testing and snapping, CAD UI panels. |
| **Fusion Export Bridge** | `/fusion-addin` | **Autodesk Fusion Python API** | Cross-platform `ExportToDrawingApp` add-in exporting active assemblies to STEP AP242 + JSON metadata sidecar (appearances, RGB colors, suppressed states, custom BOM properties) and launching DrawTool via `edraw://open?file=...` or CLI argument. |
| **Shared Schemas** | `/shared` | **FlatBuffers / JSON / TS / C++ / Rust** | Cross-language binary IPC frame definitions, project cache schemas, and CAD document data models. |

---

## Professional 2D CAD Feature Set

The data models, state store, and modular tool architecture are designed from day one to support six core CAD drafting domains:

1. **Multi-Layer & Floorplan Architecture**
   - Full CAD `LayerTable` (On/Off, Freeze/Thaw, Lock/Unlock, True Color override, ISO Lineweights, Linetypes, Plot/No-Plot).
   - Automatic color-to-layer mapping from 3D part appearances.
   - Z-elevation horizontal cut planes (`Z_min` to `Z_max`) with automatic cut-fill hatching for facility floorplans.
2. **Advanced Views & Sectioning**
   - Orthographic, Isometric/Dimetric/Trimetric, and Auxiliary views.
   - Broken-out, Full, Half, and Offset Section views (with custom cutting-plane polylines).
   - Detail views (magnified callouts) and Break views (for long conveyors, piping, and structural spans).
3. **Precision Dimensioning & GD&T**
   - Linear, Baseline, Chain/Ordinate (column grids and anchor bolts), Angular, Radial, Diameter, Arc Length, and Hole/Thread callouts.
   - GD&T feature control frames, Datum tags, Surface Finish, and Weld symbols.
4. **Associative BOM, Ballooning & Tables**
   - Live BOM linked to the 3D XCAF assembly tree (Item #, Part Number, Description, Material, Qty, Mass, Custom Properties).
   - Smart magnetic Ballooning (circular, split-circle, triangle, hexagon), revision tables, and hole tables.
5. **2D Drafting, Hatching & Symbols**
   - Native 2D sketching and editing tools (lines, polylines, arcs, circles, splines, trim/extend, offset, mirror, array).
   - Associative ANSI/ISO and RGB solid hatching, plus reusable engineering and site symbol blocks.
6. **Custom Title Blocks & Multi-Sheet Management**
   - Multi-sheet manager supporting ISO A0–A4, ANSI A–E, ARCH A–E, and custom plotter rolls.
   - Parametric Title Block Designer with dynamic property tokens (`{{sheet.number}}`, `{{project.name}}`, `{{scale}}`, `{{date}}`), vector logos, and border zone grids.

---

## Planned Monorepo Layout

```text
DrawTool/
├── .github/
│   └── workflows/
│       └── build-and-release.yml   # Cross-platform CI (macOS ARM64 .dmg/.app + Windows x64 .msi/.exe)
├── engine/                         # C++20 OpenCascade XCAF + HLR + DXF/PDF/SVG kernel
│   ├── CMakeLists.txt
│   └── CMakePresets.json           # macos-arm64 & windows-x64 build presets
├── frontend/                       # React + TypeScript + Vite + WebGL2 2D viewport & CAD panels
├── fusion-addin/                   # Cross-platform Autodesk Fusion Python exporter (ExportToDrawingApp)
├── scripts/
│   └── setup-macos.sh              # Idempotent Apple Silicon developer bootstrap script
├── shared/                         # Cross-language binary/JSON schemas (FlatBuffers, TS, C++, Rust)
└── src-tauri/                      # Tauri v2 Rust desktop shell, IPC, .edraw cache
    └── binaries/                   # Gitignored target-triple sidecars (cad-engine-<target-triple>)
```

---

## Target Platforms & Development Environment

Initial development, compilation, and testing target **macOS Apple Silicon (`aarch64-apple-darwin`)**, while keeping all C++, Rust, and TypeScript code portable for **Windows x64 (`x86_64-pc-windows-msvc`)** builds verified continuously in CI.

### macOS Apple Silicon (`aarch64-apple-darwin`) — Primary Dev Environment

**Prerequisites:**
- Xcode Command Line Tools
- [Homebrew](https://brew.sh/) (`opencascade`, `tbb`, `nlohmann-json`, `cmake`, `ninja`) or `vcpkg` (`arm64-osx`)
- Rust toolchain with `aarch64-apple-darwin` target
- Node.js & `pnpm`

**Planned Bootstrap Workflow (Phase 1):**
```bash
# Installs prerequisites, builds /engine -> /src-tauri/binaries/cad-engine-aarch64-apple-darwin,
# and verifies `cargo tauri dev` launches cleanly.
./scripts/setup-macos.sh
```

### Windows x64 (`x86_64-pc-windows-msvc`) & CI

- **Local Toolchain:** MSVC + `vcpkg` (`x64-windows`) + CMake preset `windows-x64` (`engine/CMakePresets.json`), producing `cad-engine-x86_64-pc-windows-msvc.exe`.
- **Continuous Verification:** Planned `.github/workflows/build-and-release.yml` builds and packages both `macos-latest` (ARM64 `.dmg`/`.app`) and `windows-latest` (x64 `.msi`/`.exe`) on every update.

---

## Cross-Platform Guardrails & Constraints

- **Zero Platform-Specific Path/API Leakage:** Use `std::filesystem` in C++20, `std::path::PathBuf` in Rust, and Tauri's path APIs in TypeScript. Never hardcode `/` or `\` separators or OS-specific fonts.
- **Strict WebGL2 Parity:** Use standard **WebGL2** (`#version 300 es` shaders) only for the initial renderer — avoid WebGPU-only APIs so rendering stays identical across macOS `WKWebView` and Windows `WebView2`.
- **Binary IPC Memory Discipline:** Stream geometry between `/engine` and `/src-tauri` using binary IPC (FlatBuffers / length-prefixed binary frames over local socket or shared memory); never serialize multi-gigabyte geometry over JSON.
- **Double-Precision Model Storage:** Store all model coordinates in double-precision (`double` / `f64`) real-world millimeters.

---

## Phase 1 Implementation Roadmap

- [ ] **Monorepo & CI Scaffolding:** Set up `/src-tauri` (with `tauri.conf.json` sidecar config), `/engine` (`CMakeLists.txt`, `CMakePresets.json`), `/frontend`, `/fusion-addin`, `/shared`, and `.github/workflows/build-and-release.yml`.
- [ ] **macOS ARM64 Bootstrap:** Implement idempotent `/scripts/setup-macos.sh` to install dependencies, build `cad-engine-aarch64-apple-darwin`, and verify `cargo tauri dev`.
- [ ] **Core Schemas & Binary Cache:** Implement cross-language `/shared` schemas, the XCAF instanced STEP loader, and the binary `.edraw` project cache (< 2 s reopen target).
