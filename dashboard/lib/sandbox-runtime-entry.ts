import * as React from "react";
import { createRoot } from "react-dom/client";
import { transform } from "sucrase";

declare global {
  interface Window {
    __BSF_SANDBOX__?: {
      React: typeof React;
      createRoot: typeof createRoot;
      transform: typeof transform;
    };
  }
}

window.__BSF_SANDBOX__ = { React, createRoot, transform };
