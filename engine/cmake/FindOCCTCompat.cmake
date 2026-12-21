include_guard(GLOBAL)

find_package(OpenCASCADE REQUIRED)

set(_occt_candidates
  TKernel
  TKMath
  TKG2d
  TKG3d
  TKGeomBase
  TKBRep
  TKGeomAlgo
  TKTopAlgo
  TKPrim
  TKMesh
  TKHLR
  TKCDF
  TKLCAF
  TKCAF
  TKXCAF
  TKXSBase
)

# OCCT 7.8+ consolidated data-exchange libraries (TKDESTEP, TKDEIGES, TKDEGLTF);
# OCCT 7.6/7.7 uses TKXDESTEP/TKSTEP*, TKXDEIGES/TKIGES, TKRWMesh.
if(TARGET TKDESTEP)
  list(APPEND _occt_candidates TKDESTEP)
else()
  list(APPEND _occt_candidates TKXDESTEP TKSTEP TKSTEPBase TKSTEPAttr TKSTEP209)
endif()

if(TARGET TKDEIGES)
  list(APPEND _occt_candidates TKDEIGES)
else()
  list(APPEND _occt_candidates TKXDEIGES TKIGES)
endif()

set(DRAWTOOL_HAS_GLTF 0)
if(EXISTS "${OpenCASCADE_INCLUDE_DIR}/RWGltf_CafReader.hxx")
  if(TARGET TKDEGLTF)
    list(APPEND _occt_candidates TKDEGLTF)
    set(DRAWTOOL_HAS_GLTF 1)
  elseif(TARGET TKRWMesh)
    list(APPEND _occt_candidates TKRWMesh)
    set(DRAWTOOL_HAS_GLTF 1)
  endif()
endif()

set(OCCT_COMPAT_LIBS "")
foreach(_lib IN LISTS _occt_candidates)
  if(TARGET "${_lib}")
    list(APPEND OCCT_COMPAT_LIBS "${_lib}")
  else()
    find_library(_found_${_lib} NAMES "${_lib}" HINTS "${OpenCASCADE_LIBRARY_DIR}")
    if(_found_${_lib})
      list(APPEND OCCT_COMPAT_LIBS "${_found_${_lib}}")
    else()
      message(WARNING "OCCT library ${_lib} not found; skipping optional target")
    endif()
  endif()
endforeach()

message(STATUS "DrawTool OCCT Version: ${OpenCASCADE_VERSION}")
message(STATUS "DrawTool OCCT Include Dir: ${OpenCASCADE_INCLUDE_DIR}")
message(STATUS "DrawTool OCCT glTF Support: ${DRAWTOOL_HAS_GLTF}")
