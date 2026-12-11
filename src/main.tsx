import { Component, StrictMode, type ErrorInfo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";

interface ErrorBoundaryState {
  errorMessage: string | null;
}

class StudioErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { errorMessage: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { errorMessage: error?.message || "Unexpected Studio error" };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("ScrollForge UI error:", error, info.componentStack);
  }

  render() {
    if (this.state.errorMessage) {
      return (
        <div
          role="alert"
          style={{
            width: "100%",
            height: "100%",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: "12px",
            padding: "24px",
            background: "var(--stage, #0b0b0b)",
            color: "var(--tx, #f6ffd9)",
            textAlign: "center",
          }}
        >
          <div style={{ fontSize: "15px", fontWeight: 600 }}>ScrollForge needed to reset its view</div>
          <div style={{ fontSize: "12px", color: "var(--tx2, #b9c79e)", maxWidth: "420px" }}>
            {this.state.errorMessage}
          </div>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              height: "32px",
              padding: "0 14px",
              borderRadius: "8px",
              background: "var(--acc, #c9f31d)",
              color: "var(--onacc, #0b0b0b)",
              fontWeight: 600,
              fontSize: "12px",
            }}
          >
            Reload Studio
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <StudioErrorBoundary>
      <App />
    </StudioErrorBoundary>
  </StrictMode>,
);
