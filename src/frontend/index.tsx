import React from "react";
import ReactDOM from "react-dom/client";
import "./index.css";
import App from "./App";
import reportWebVitals, { reportEntryTiming } from "./reportWebVitals";
import { currentView } from "./services/responseTiming";
import "@mantine/core/styles.css";
import "@mantine/notifications/styles.css";
import { MantineProvider } from "@mantine/core";
import { Notifications } from "@mantine/notifications";
import { AuthProvider } from "./contexts/AuthContext";
import { theme } from "./theme";
import { QueryClientProvider } from "@tanstack/react-query";
import { trpc } from "./services/trpc";
import { trpcClient } from "./services/trpcClient";
import { queryClient } from "./queryClient";
import { initAnalytics } from "./services/analytics";

if (initAnalytics()) reportWebVitals(reportEntryTiming(currentView()));

const root = ReactDOM.createRoot(
  document.getElementById("root") as HTMLElement,
);

root.render(
  <React.StrictMode>
    <MantineProvider theme={theme} defaultColorScheme="dark">
      <trpc.Provider client={trpcClient} queryClient={queryClient}>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <App />
            <Notifications position="top-right" />
          </AuthProvider>
        </QueryClientProvider>
      </trpc.Provider>
    </MantineProvider>
  </React.StrictMode>,
);
