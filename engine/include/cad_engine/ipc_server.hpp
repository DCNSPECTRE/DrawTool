#pragma once

#include <string>

namespace drawtool {

// Runs the cross-platform local IPC server (POSIX AF_UNIX socket on macOS/Linux,
// Named Pipe on Windows) using length-prefixed FlatBuffers IpcMessage envelopes.
int runIpcServer(const std::string& endpoint);

}  // namespace drawtool
