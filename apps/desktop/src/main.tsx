import React from "react";
import ReactDOM from "react-dom/client";
import { KnowledgeWorkspace, type WorkspaceUpdateGuard } from "@knowledge-agent/workspace";
import { LanguageProvider } from "@knowledge-agent/ui";
import { createDesktopWorkspaceAdapter } from "./desktopWorkspaceAdapter";
import { DesktopUpdateNotifier } from "./DesktopUpdateNotifier";
import "@knowledge-agent/workspace/styles.css";
import "./desktop-update.css";

const adapter = createDesktopWorkspaceAdapter();
const updateGuard = React.createRef<WorkspaceUpdateGuard>();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <LanguageProvider>
      <KnowledgeWorkspace adapter={adapter} updateGuard={updateGuard} />
      <DesktopUpdateNotifier prepareWorkspace={async () => await updateGuard.current?.prepare() ?? false} />
    </LanguageProvider>
  </React.StrictMode>
);
