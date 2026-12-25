import { useEffect } from "react";
import { CadViewport } from "@/components/CadViewport";
import { Toolbar } from "@/components/Toolbar";
import { AssemblyTreePanel } from "@/components/AssemblyTreePanel";
import { LayerManagerPanel } from "@/components/LayerManagerPanel";
import { SheetBar } from "@/components/SheetBar";
import {
  importModelFile,
  listenForLaunchPayloads,
  pingEngine,
  projectViewBinary,
} from "@/bridge/tauriBridge";
import { geometryStore } from "@/engine/geometryStore";
import { useDocumentStore } from "@/store/documentStore";
import { useViewportStore } from "@/store/viewportStore";

export function App() {
  useEffect(() => {
    let unlisten: (() => void) | undefined;

    void pingEngine().then((pong) => {
      useViewportStore
        .getState()
        .setStatusMessage(
          `Engine ${pong.engineVersion} (${pong.occtVersion}, ${pong.threadCount} threads)`
        );
    });

    void listenForLaunchPayloads(async (payload) => {
      try {
        const summary = await importModelFile(payload.filePath, payload.metaJsonPath);
        useDocumentStore.getState().setLoadedModelInfo({
          sourceModelPath: payload.filePath,
          cachePath: summary.cachePath,
          sourceSha256: summary.sourceSha256,
          xcafNodes: summary.nodes,
        });
        const view = useDocumentStore.getState().doc.views[0];
        const buf = await projectViewBinary({
          cachePath: summary.cachePath,
          viewId: view.id,
          viewMatrix: view.viewMatrix,
          zCut: view.zCut,
        });
        geometryStore.loadFromEd2dBuffer(buf);
      } catch (err) {
        useViewportStore
          .getState()
          .setStatusMessage(
            `Deep-link open failed: ${err instanceof Error ? err.message : String(err)}`
          );
      }
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      unlisten?.();
    };
  }, []);

  return (
    <div className="app-shell">
      <Toolbar />
      <main className="workspace">
        <div className="left-rail">
          <AssemblyTreePanel />
          <LayerManagerPanel />
        </div>
        <div className="viewport-host">
          <CadViewport />
        </div>
      </main>
      <SheetBar />
    </div>
  );
}

export default App;
