cmake_minimum_required(VERSION 3.23)

project(cad-engine VERSION 0.1.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

list(APPEND CMAKE_MODULE_PATH "${CMAKE_CURRENT_SOURCE_DIR}/cmake")

include(CTest)
include(FetchContent)
include(FindOCCTCompat)

find_package(TBB REQUIRED)
find_package(nlohmann_json REQUIRED)

set(_use_system_flatbuffers FALSE)
find_package(flatbuffers CONFIG QUIET)
if(flatbuffers_FOUND AND DEFINED flatbuffers_VERSION AND flatbuffers_VERSION VERSION_GREATER_EQUAL "24.0.0")
  find_program(FLATC_EXECUTABLE NAMES flatc)
  if(FLATC_EXECUTABLE)
    set(_use_system_flatbuffers TRUE)
  endif()
endif()

if(_use_system_flatbuffers)
  message(STATUS "Using system/vcpkg FlatBuffers ${flatbuffers_VERSION} (${FLATC_EXECUTABLE})")
  if(TARGET flatbuffers::flatbuffers)
    set(FLATBUFFERS_LINK_TARGET flatbuffers::flatbuffers)
  else()
    set(FLATBUFFERS_LINK_TARGET flatbuffers)
  endif()
  set(FLATC_TARGET "${FLATC_EXECUTABLE}")
else()
  message(STATUS "Fetching FlatBuffers v25.2.10 for C++/Rust IPC schema parity")
  set(FLATBUFFERS_BUILD_TESTS OFF CACHE BOOL "" FORCE)
  set(FLATBUFFERS_BUILD_FLATC ON CACHE BOOL "" FORCE)
  set(FLATBUFFERS_INSTALL OFF CACHE BOOL "" FORCE)
  FetchContent_Declare(
    flatbuffers
    GIT_REPOSITORY https://github.com/google/flatbuffers.git
    GIT_TAG v25.2.10
  )
  FetchContent_MakeAvailable(flatbuffers)
  set(FLATBUFFERS_LINK_TARGET flatbuffers)
  set(FLATC_TARGET $<TARGET_FILE:flatc>)
endif()

set(IPC_SCHEMA "${CMAKE_CURRENT_SOURCE_DIR}/../shared/schemas/ipc.fbs")
set(GENERATED_DIR "${CMAKE_CURRENT_BINARY_DIR}/generated")
set(IPC_GENERATED_HEADER "${GENERATED_DIR}/ipc_generated.h")

file(MAKE_DIRECTORY "${GENERATED_DIR}")

add_custom_command(
  OUTPUT "${IPC_GENERATED_HEADER}"
  COMMAND "${FLATC_TARGET}" --cpp -o "${GENERATED_DIR}" "${IPC_SCHEMA}"
  DEPENDS "${IPC_SCHEMA}"
  COMMENT "Generating FlatBuffers C++ IPC header from shared/schemas/ipc.fbs"
  VERBATIM
)
add_custom_target(generate_ipc_headers DEPENDS "${IPC_GENERATED_HEADER}")

add_library(cad_engine_core STATIC
  src/step_importer.cpp
  src/iges_gltf_importers.cpp
  src/cache_io.cpp
  src/projection_postprocess.cpp
  src/fast_preview_projector.cpp
  src/hlr_projector.cpp
  src/dxf_svg_pdf_exporter.cpp
  src/pdf_font_embedder.cpp
  src/ipc_server.cpp
)

add_dependencies(cad_engine_core generate_ipc_headers)

target_include_directories(cad_engine_core
  PUBLIC
    "${CMAKE_CURRENT_SOURCE_DIR}/include"
    "${CMAKE_CURRENT_SOURCE_DIR}/../shared/cache-format"
    "${GENERATED_DIR}"
    "${OpenCASCADE_INCLUDE_DIR}"
)

target_compile_definitions(cad_engine_core
  PUBLIC
    DRAWTOOL_ENGINE_VERSION="${PROJECT_VERSION}"
    DRAWTOOL_HAS_GLTF=${DRAWTOOL_HAS_GLTF}
)

if(WIN32)
  target_compile_definitions(cad_engine_core PUBLIC NOMINMAX WIN32_LEAN_AND_MEAN _CRT_SECURE_NO_WARNINGS)
endif()

target_link_libraries(cad_engine_core
  PUBLIC
    ${OCCT_COMPAT_LIBS}
    TBB::tbb
    nlohmann_json::nlohmann_json
    ${FLATBUFFERS_LINK_TARGET}
)

if(APPLE)
  target_link_libraries(cad_engine_core PUBLIC "-framework CoreText" "-framework CoreFoundation")
elseif(WIN32)
  target_link_libraries(cad_engine_core PUBLIC gdi32)
endif()

add_executable(cad-engine src/main.cpp)
target_link_libraries(cad-engine PRIVATE cad_engine_core)

if(APPLE)
  set_target_properties(cad-engine PROPERTIES
    BUILD_WITH_INSTALL_RPATH TRUE
    INSTALL_RPATH "@executable_path/../Resources/libs;@executable_path"
  )
elseif(UNIX)
  set_target_properties(cad-engine PROPERTIES
    BUILD_WITH_INSTALL_RPATH TRUE
    INSTALL_RPATH "$ORIGIN/../lib;$ORIGIN"
  )
endif()

if(BUILD_TESTING)
  add_executable(test_xcaf_cache_preview tests/test_xcaf_cache_preview.cpp)
  target_link_libraries(test_xcaf_cache_preview PRIVATE cad_engine_core)
  add_test(NAME test_xcaf_cache_preview COMMAND test_xcaf_cache_preview)
endif()
