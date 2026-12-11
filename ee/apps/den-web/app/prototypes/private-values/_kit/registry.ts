import { defineCase, type CaseDef } from "../case";
import { Preview as denFrame } from "./den-frame";
import { Preview as policyDial } from "./policy-dial";
import { Preview as routeRules } from "./route-rules";
import { Preview as today } from "./today";
import { Preview as tryRequest } from "./try-request";

const kit = (id: string, title: string, summary: string, Component: CaseDef["Component"]) => defineCase({ id: `kit-${id}`, group: "Components", title, summary, built: true, Component });

export const KIT: CaseDef[] = [
  kit("policy-dial", "The dial", "One rule as a row: the five-step dial and its lock.", policyDial),
  kit("route-rules", "Routes", "Rules as rows: a source, a place and a dial.", routeRules),
  kit("try-request", "Try a request", "The outcome for one member and one request, with its trace.", tryRequest),
  kit("den-frame", "The page frame", "The Den page an admin is on, to stage a case in.", denFrame),
  kit("today", "Today's rows", "The real permission rows that ship today.", today),
];
