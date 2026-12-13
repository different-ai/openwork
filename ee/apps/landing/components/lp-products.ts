import { ArrowRightLeft, Bot, Globe, Monitor, Plug, Route, type LucideIcon } from "lucide-react";
import { workflowGuide } from "../lib/cowork-workflows";

export type LpProductKey = "mcp-gateway" | "ai-gateway" | "desktop-app" | "cloud-app";

type LpProduct = {
  key: LpProductKey;
  name: string;
  href: string;
  line: string;
  icon: LucideIcon;
};

export const LP_PRODUCTS: LpProduct[] = [
  { key: "desktop-app", name: "Desktop", href: "/desktop", line: "Work with files and apps on your computer.", icon: Monitor },
  { key: "mcp-gateway", name: "Connect", href: "/connect", line: "Use your apps and share repeatable tasks.", icon: Plug },
  { key: "ai-gateway", name: "AI Gateway", href: "/ai-gateway", line: "Choose models, manage access and set budgets.", icon: Route },
  { key: "cloud-app", name: "Cloud & admin", href: "/cloud", line: "Manage your team, policies and web access.", icon: Globe }
];

export const PRODUCT_MENU = [
  LP_PRODUCTS[0],
  { key: "workbot", name: "Workbot", href: "/cloud#workbot", line: "Ask in a browser and get updates in Slack.", icon: Bot },
  ...LP_PRODUCTS.slice(1),
  { key: "workflows", name: "Coming from Claude?", href: workflowGuide, line: "Find your Cowork, Artifacts and Duet workflows.", icon: ArrowRightLeft }
];
