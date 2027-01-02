import ReactDOM from "react-dom/client";
import { MemoryRouter } from "react-router";

import { desktopBridge } from "@/app/lib/desktop";
import { bootstrapTheme } from "@/app/theme";
import { TooltipProvider } from "@/components/ui/tooltip";
import "@/app/index.css";

import { Gallery } from "./gallery";

Reflect.set(desktopBridge, "computerAnswerRequest", async () => undefined);

bootstrapTheme();

const root = document.getElementById("root");
if (!root) throw new Error("Root element not found");

ReactDOM.createRoot(root).render(
  <TooltipProvider>
    <MemoryRouter>
      <Gallery />
    </MemoryRouter>
  </TooltipProvider>,
);
