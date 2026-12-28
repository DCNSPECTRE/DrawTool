# DrawTool

> **Fusion --> Site Drawings**

> **Project Status:** Phases 1, 2A–2C, and 3 implemented — Inventor/Fusion 360-inspired drafting UI (Light & Dark themes), full-page outlined sheets, Custom Title Block Designer & DXF/SVG/JSON importer, GD&T/symbols, revision & hole tables, 2D modify tools, BOM/ballooning, section/detail/break views, `.edraw` persistence, zero-GPL DXF/SVG/PDF export, and Fusion add-in E2E bridge.

DrawTool is a standalone, cross-platform desktop 2D engineering drawing, facility layout, and CAD drafting application built for **macOS Apple Silicon (`aarch64-apple-darwin`)** and **Windows x64 (`x86_64-pc-windows-msvc`)**. It is designed to ingest massive 3D site and facility assemblies (**1.5 GB to 3.8+ GB**) while preserving component RGB colors and assembly hierarchy, and to provide a complete 60 FPS 2D CAD drafting environment.

---

## Core Capabilities & Performance Targets

- **Massive 3D Assembly Ingestion:** Load 1.5 GB–3.8+ GB facility and site models in **STEP AP214/AP242** (Phase 1 active), with **IGES** and **glTF/GLB** wired behind a unified `IModelImporter` interface and **IFC** (`IfcOpenShell`) planned behind the same interface in Phase 2+, preserving part names, sRGB appearances, layers, and XCAF assembly hierarchy.
- **Instanced Memory Efficiency:** Deduplicate repeated components via OpenCascade XCAF (`TDF_Label` + 4×4 `gp_Trsf` transforms in real-world `double` millimeters) so multi-GB assemblies remain lean in RAM.
- **3-Tier Projection Pipeline:**
  - **Tier 1 — Fast Preview Mode (Phase 1 active):** Parallel edge/mesh extraction (`BRepMesh_IncrementalMesh` + oneTBB) targeting **< 500 ms** view placement on 3+ GB assemblies, with Z-elevation horizontal cut plane slicing.
  - **Tier 2 — Scalable Polygon HLR (`HLRBRep_PolyAlgo`):** Default background hidden-line removal for large facility assemblies.
  - **Tier 3 — Exact Vector HLR (`HLRBRep_Algo`):** Cancellable on-demand exact analytic projection for detail and subassembly views.
- **Fast Project Reopening:** Split storage combining a portable SQLite `.edraw` project file with a content-addressed, memory-mapped `.edrawcache` geometry cache (`memmap2`), targeting **< 2 seconds** to reopen 1.5–3.8 GB facility models on macOS and Windows.
- **60 FPS 2D Viewport:** GPU-accelerated **WebGL2 (`#version 300 es`)** instanced quad renderer with CPU `f64 → f32` Relative-to-Center (RTC) origin rebasing and a spatial **R-Tree (`rbush`)** in `f64` mm for instant hit-testing and snapping across **1,000,000+ projected 2D segments**.
- **Zero-GPL Native Vector Export:** Direct C++20 writers for **DXF R2010 (`AC1024`)**, **SVG**, and **vector PDF** preserving layers, ISO lineweights, and true RGB colors without GPL dependencies.

---

## Cross-Platform Architecture

```mermaid
flowchart LR
    Fusion["Autodesk Fusion Add-In (/fusion-addin)"] -->|"STEP AP242 + .meta.json / edraw://"| Shell["Tauri v2 Shell (/src-tauri, Rust)"]
    Files["3D Models (STEP, IGES, glTF/GLB)"] --> Shell
    Shell <-->|"Local IPC (Unix Socket / Named Pipe + FlatBuffers)"| Engine["Native CAD Kernel (/engine, C++20 + OCCT + oneTBB)"]
    Shell <-->|"SQLite .edraw"| ProjectDB[("Project File (.edraw)")]
    Engine <-->|"mmap aligned EDRW/ED2D"| Cache[("Binary Cache (.edrawcache)")]
    Cache -->|"memmap2 Zero-Copy"| Shell
    Shell <-->|"Binary ArrayBuffer / Tauri IPC"| Frontend["2D CAD Viewport (/frontend, React + WebGL2 + rbush)"]
    Engine -->|"Zero-GPL C++20 Export"| Exports["DXF R2010 / SVG / PDF"]
```

### Tech Stack

| Layer | Directory | Stack | Key Responsibilities |
| :--- | :--- | :--- | :--- |
| **Desktop Shell & IPC** | `/src-tauri` | **Tauri v2 (Rust)** | OS-native webviews (`WKWebView` on macOS, `WebView2` on Windows), target-triple sidecar lifecycle (`bundle.externalBin`), `memmap2` zero-copy reads, SQLite `.edraw` project storage, local socket / Named Pipe IPC client, `edraw://` deep-link + `--open` CLI fallback. |
| **Native CAD Kernel** | `/engine` | **C++20 + OCCT + oneTBB + CMake** | Self-contained native sidecar binary (`cad-engine`), portable multi-threading (`oneTBB` + OCCT `OSD_Parallel`), `STEPCAFControl_Reader` + `TDocStd_Document("MDTV-XCAF")`, 3-tier projection (`FastPreview` / `HLRBRep_PolyAlgo` / `HLRBRep_Algo`), zero-GPL DXF R2010 / SVG / PDF writers. |
| **2D CAD Viewport & UI** | `/frontend` | **React + TypeScript + Vite + WebGL2** | Strict WebGL2 (`#version 300 es`) instanced screen-space quad renderer (macOS Metal-backed & Windows DirectX-backed ANGLE parity), CPU `f64 → f32` RTC rebasing, `rbush` `f64` snapping, Zustand + Immer + Command Undo/Redo, Day-1 CAD schemas. |
| **Fusion Export Bridge** | `/fusion-addin` | **Autodesk Fusion Python API** | Cross-platform `ExportToDrawingApp` add-in exporting STEP AP242 + `.meta.json` sidecar (appearances, RGB colors, suppressed states, custom BOM properties) and launching DrawTool via `edraw://open?file=...` with `--open` CLI fallback. |
| **Shared Schemas** | `/shared` | **FlatBuffers / C++ / Rust / TS / JSON Schema** | Cross-language FlatBuffers control-plane IPC (`ipc.fbs`), aligned `EDRW` / `ED2D` binary cache headers, and CAD document JSON Schema. |

---

## Professional 2D CAD Feature Set

The data models, Zustand store, and modular `ICadTool` architecture support six core CAD drafting domains from Day 1:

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

## Monorepo Layout

```text
DrawTool/
├── .github/
│   └── workflows/
│       └── build-and-release.yml   # Cross-platform CI (macOS ARM64 .dmg/.app + Windows x64 .msi/.exe)
├── engine/                         # C++20 OpenCascade XCAF + Projection + Zero-GPL Vector Export kernel
│   ├── CMakeLists.txt
│   ├── CMakePresets.json           # macos-arm64, macos-arm64-vcpkg, windows-x64, linux-x64 presets
│   └── vcpkg.json
├── frontend/                       # React + TypeScript + Vite + WebGL2 2D viewport & CAD panels
├── fusion-addin/                   # Cross-platform Autodesk Fusion Python exporter (ExportToDrawingApp)
├── scripts/
│   ├── setup-macos.sh              # Idempotent Apple Silicon developer bootstrap script
│   └── bundle-sidecar-libs.sh      # Stages OCCT/oneTBB .dylib dependencies & RPATHs for standalone bundles
├── shared/                         # Cross-language binary/JSON schemas (FlatBuffers, C++, Rust, TS)
└── src-tauri/                      # Tauri v2 Rust desktop shell, local binary IPC, SQLite .edraw, memmap2
    ├── binaries/                   # Gitignored target-triple sidecars (cad-engine-<target-triple>)
    └── resources/libs/             # Gitignored runtime shared libs for standalone packaging
```

---

## Target Platforms & Development Environment

Initial development, compilation, and testing target **macOS Apple Silicon (`aarch64-apple-darwin`)**, while keeping all C++, Rust, and TypeScript code portable for **Windows x64 (`x86_64-pc-windows-msvc`)** builds verified continuously in CI.

### macOS Apple Silicon (`aarch64-apple-darwin`) — Primary Dev Environment

**Prerequisites:**
- Xcode Command Line Tools
- [Homebrew](https://brew.sh/) (`opencascade`, `tbb`, `nlohmann-json`, `flatbuffers`, `cmake`, `ninja`, `pnpm`) or `vcpkg` (`arm64-osx`, set `DRAWTOOL_USE_VCPKG=1`)
- Rust toolchain with `aarch64-apple-darwin` target

**Bootstrap & Run:**
```bash
# Installs prerequisites, builds /engine -> /src-tauri/binaries/cad-engine-aarch64-apple-darwin,
# stages runtime .dylibs, verifies frontend + Rust checks, and optionally runs `cargo tauri dev`.
./scripts/setup-macos.sh --launch
```

### Windows x64 (`x86_64-pc-windows-msvc`) & CI

- **Local Toolchain:** MSVC + `vcpkg` (`x64-windows`) + CMake preset `windows-x64` (`engine/CMakePresets.json`), producing `cad-engine-x86_64-pc-windows-msvc.exe`.
- **Continuous Verification:** `.github/workflows/build-and-release.yml` runs frontend/Python checks on `ubuntu-latest`, compiles and packages `macos-latest` (ARM64 `.dmg`/`.app`), and compiles and packages `windows-latest` (x64 `.msi`/`.exe`) on every PR and `main` push.

---

## Cross-Platform Guardrails & Constraints

- **Zero Platform-Specific Path/API Leakage:** Use `std::filesystem` in C++20, `std::path::PathBuf` in Rust, and Tauri's path APIs in TypeScript. Never hardcode `/` or `\` separators or OS-specific fonts.
- **Strict WebGL2 Parity:** Use standard **WebGL2** (`#version 300 es` shaders) only — avoid WebGPU-only APIs so rendering stays identical across macOS `WKWebView` and Windows `WebView2`.
- **Binary IPC Memory Discipline:** Stream geometry via local sockets / Named Pipes (FlatBuffers control frames) and `memmap2` aligned buffers; never serialize multi-gigabyte geometry over JSON.
- **Double-Precision Model Storage:** Store all model coordinates in double-precision (`double` / `f64`) real-world millimeters, applying CPU RTC origin rebasing before WebGL2 `f32` upload.
- **Proprietary License Hygiene:** Keep copyleft GPL libraries out of `cad-engine`; dynamically link LGPL-2.1 OCCT libraries and use custom zero-GPL C++20 DXF R2010 / SVG / PDF writers.

---

## Implementation Roadmap

- [x] **Phase 1 — Monorepo & Core Vertical Slice:** `/src-tauri`, `/engine` (`CMakeLists.txt`, `CMakePresets.json`, `vcpkg.json`), `/frontend`, `/fusion-addin`, `/shared`, `/scripts`, `.github/workflows/build-and-release.yml`, macOS ARM64 bootstrap + `.dylib` bundling, XCAF instanced STEP loader, `.edrawcache` mmap cache, parallel Fast Preview projection, and WebGL2 `f64`-RTC viewport.
- [x] **Phase 2A — Usable Drawing & Export Loop:** Standard view selector (Top/Front/Back/Left/Right/Isometric) + editable `Z_min`/`Z_max` bounds, Tier 2 `HLRBRep_PolyAlgo` & cancellable Tier 3 `HLRBRep_Algo`, Save/Open `.edraw` (6-table SQLite sync), composite DXF R2010 / SVG / PDF export, interactive Assembly Tree visibility/highlight, and automatic color-to-layer mapping.
- [x] **Phase 2B — Dimensioning, Sketching & Sheets:** Linear, Baseline, Ordinate, Angular, Radial, and Diameter dimensions; 2D Sketch tools (Line, Polyline, Rectangle, Circle, Hatch) with Undo/Redo and vector export; ISO/ANSI/ARCH/Custom Roll sheet frames, zone grids, scaled viewports, and editable parametric Title Block tokens.
- [x] **Phase 2C — BOM, Balloons, Derived Views & Fusion Bridge:** Live BOM table linked to XCAF tree with inline overrides & CSV export, magnetic balloon callouts & alignment, Section views with triangle-plane cut-fill hatching, Detail & Break views, hardened Fusion add-in E2E (`ExportToDrawingApp`), and optional out-of-process IFC conversion (`IfcConvert`).
- [x] **Phase 3 — Inventor/Fusion UI, Outlined Sheets, Custom Title Blocks & GD&T:** Light & Dark drafting themes, Quick Access Bar + 6-tab Ribbon, collapsible Model Browser (`Browser`/`Layers`/`BOM`), ViewCube + floating Navigation/OSNAP bar, full-page outlined sheet launch with ISO 5457 centering/crop marks & multi-view tiling, Custom Title Block Designer Studio with DXF/SVG/JSON import, vector logo embedding & local template library, GD&T Feature Control Frames, Datum Tags, Surface Finish & Weld symbols, Revision & Hole tables, `SketchArcTool`, and 2D Modify tools (`Move`, `Offset`, `Mirror`).
- [x] **Phase 4 — Free View Manipulation, 1st/3rd Angle Projections, 5 Display Styles & Remaining Inventor/Fusion Tools:** Direct drag-and-drop for views (with orthogonal alignment lock/unlock, parent-child propagation & 4 corner resize handles), projection symbols, notes, tables & annotations; 3rd & 1st Angle projection standards with movable ISO 128-30 symbols and one-click `3-View + Iso` generator; 5 view display styles (`wireframe_color`, `wireframe_bw`, `wireframe_no_hidden_bw`, `shaded_color`, `shaded_bw`) across WebGL2, 3D demo & C++ SVG/PDF/DXF export via `EDSH` companion mesh; unclamped CAD scale presets & custom ratio parser; plus `ProjectedView`, `AuxiliaryView`, `CenterMark`, `Centerline`, `TextNote`, `LeaderNote`, `RevisionCloud`, `GeneralTable`, `ChainDimension`, `HoleCallout`, `SketchSpline`, `Rotate`/`Trim`/`Fillet`/`LinearPattern`, `Auto-Balloon`, `Align Balloons`, `Units`, `ORTHO` (`F8`), `GRID` (`F9`), `BOT` ViewCube face, and `Delete` key.

