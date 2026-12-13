# `/shared` — Cross-Language Contracts

This directory holds the single source of truth for cross-language binary and JSON contracts shared across `/engine` (C++20), `/src-tauri` (Rust), and `/frontend` (TypeScript):

- `schemas/ipc.fbs`: FlatBuffers control-plane envelope (`IpcMessage`) transmitted length-prefixed (`[u32 LE length][payload]`) over local IPC (Unix domain socket on macOS/Linux, Named Pipe on Windows).
- `schemas/cad_document.schema.json`: Canonical JSON Schema for `.edraw` SQLite document state and `/frontend` TypeScript types.
- `cache-format/edrawcache_format.{hpp,rs,ts}`: Packed, 8-byte-aligned little-endian binary headers and record structs for `.edrawcache` (`EDRW` v1) and projected 2D segment buffers (`ED2D` v1), validated with compile-time layout assertions in C++ and Rust and unit tests in TypeScript.
