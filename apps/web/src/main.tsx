import React from "react";
import ReactDOM from "react-dom/client";

import { AssetInitializer } from "./components/AssetInitializer.js";

import { installPublicAssetStyles } from "./publicAssets.js";
import { applyDocumentSeo } from "./seo.js";
import "./styles.css";

const App = React.lazy(() => import("./App.js").then((module) => ({ default: module.App })));
const AdminApp = React.lazy(() => import("./components/AdminApp.js").then((module) => ({ default: module.AdminApp })));

const isAdminPath = window.location.pathname === "/admin" || window.location.pathname.startsWith("/admin/");

installPublicAssetStyles();
applyDocumentSeo(window.location.pathname);
window.addEventListener("popstate", () => applyDocumentSeo(window.location.pathname));

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <React.Suspense fallback={<div className="pageLoading" role="status">正在載入雀局…</div>}>
    {isAdminPath ? (
      <AdminApp />
    ) : (
      <AssetInitializer>
        <App />
      </AssetInitializer>
    )}
    </React.Suspense>
  </React.StrictMode>
);
