import { TRUST_CENTER_URL } from "./trust-center";

export const BRING_TO_YOUR_TEAM_PATH = "/bring-to-your-team";
export const BRING_TO_YOUR_TEAM_URL = `https://openworklabs.com${BRING_TO_YOUR_TEAM_PATH}`;

export const teamMessage = [
  "I've been using OpenWork for my own work and think we should try it as a team.",
  "It's an open-source desktop app for AI agents. It works with the model providers we already pay for, using our own keys.",
  "It's SOC 2 Type II audited and free for teams of up to 5, so a pilot costs nothing.",
  "Overview for IT and security: https://openworklabs.com/enterprise",
].join("\n\n");

export type TeamAnswer = {
  question: string;
  answer: string;
  link: { label: string; href: string; external?: boolean };
};

export const teamAnswers: TeamAnswer[] = [
  {
    question: "Is it secure?",
    answer: "SOC 2 Type II audit complete. The report and security documents are in the Trust Center.",
    link: { label: "Open the Trust Center", href: TRUST_CENTER_URL, external: true },
  },
  {
    question: "Where does our data go?",
    answer: "The desktop app runs on each person's computer and talks to the model providers you choose, with your own keys.",
    link: { label: "See how model access works", href: "/ai-gateway" },
  },
  {
    question: "What does it cost?",
    answer: "Free for teams of up to 5. The desktop app is open source under the MIT license.",
    link: { label: "See pricing", href: "/pricing" },
  },
  {
    question: "Who controls it?",
    answer: "Company single sign-on comes with the Team plan. Enterprise adds SCIM provisioning and an audit log.",
    link: { label: "See enterprise", href: "/enterprise" },
  },
];
