export const COMPANY_SIZE_OPTIONS = [
  "1-49",
  "50-200",
  "201-1,000",
  "1,000+",
] as const;

export const HOSTING_ENVIRONMENT_OPTIONS = [
  "AWS",
  "GCP",
  "Azure",
  "On-prem / private cloud",
  "Kubernetes",
  "Not sure yet",
] as const;

export const CHRISTMAS_ACCESS_OPTIONS = [
  "Yes, point of contact available with direct environment access",
  "Yes, point of contact available to pair on setup calls",
  "Needs IT or security approval first",
  "Not sure yet",
] as const;

export const LEADERSHIP_BUY_IN_OPTIONS = [
  "Yes, leadership approved",
  "Championing it internally",
  "Exploratory",
] as const;

export type ChristmasApplicationInput = {
  fullName?: unknown;
  workEmail?: unknown;
  company?: unknown;
  companySize?: unknown;
  role?: unknown;
  hostingEnvironment?: unknown;
  christmasAccess?: unknown;
  leadershipBuyIn?: unknown;
  firstWorkflow?: unknown;
  website?: unknown;
  startedAt?: unknown;
  attribution?: unknown;
};

export type ValidatedChristmasApplication = {
  fullName: string;
  workEmail: string;
  company: string;
  companySize: (typeof COMPANY_SIZE_OPTIONS)[number];
  role: string;
  hostingEnvironment: (typeof HOSTING_ENVIRONMENT_OPTIONS)[number];
  christmasAccess: (typeof CHRISTMAS_ACCESS_OPTIONS)[number];
  leadershipBuyIn: (typeof LEADERSHIP_BUY_IN_OPTIONS)[number];
  firstWorkflow: string;
};

export const CHRISTMAS_REQUIREMENTS = [
  {
    title: "A point of contact during Christmas",
    body: "Someone on your side available over the two-week window so we can coordinate setup and get your team running without waiting until January.",
  },
  {
    title: "Onboarding access to your environment",
    body: "Temporary deployment access to your cloud VPC, Kubernetes cluster, or on-prem host, or an infra engineer who can pair with us on live calls.",
  },
  {
    title: "Your models and internal tools",
    body: "Routing to your model provider or AI gateway (Bedrock, Vertex, Azure, LiteLLM, OpenAI, Anthropic, or local models) plus the first internal connectors you want live.",
  },
  {
    title: "Leadership buy-in for the 60-day trial",
    body: "An internal sponsor who wants real users running OpenWork during the free 60-day trial once setup is complete.",
  },
] as const;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function cleanString(value: unknown, maxLength: number) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function pickAllowed<const T extends readonly string[]>(value: unknown, allowed: T): T[number] | null {
  const cleaned = cleanString(value, 200);
  return allowed.includes(cleaned) ? cleaned : null;
}

export function validateChristmasApplication(
  input: ChristmasApplicationInput,
): { ok: true; data: ValidatedChristmasApplication } | { ok: false; error: string } {
  const fullName = cleanString(input.fullName, 120);
  const workEmail = cleanString(input.workEmail, 240).toLowerCase();
  const company = cleanString(input.company, 160);
  const companySize = pickAllowed(input.companySize, COMPANY_SIZE_OPTIONS);
  const role = cleanString(input.role, 160);
  const hostingEnvironment = pickAllowed(input.hostingEnvironment, HOSTING_ENVIRONMENT_OPTIONS);
  const christmasAccess = pickAllowed(input.christmasAccess, CHRISTMAS_ACCESS_OPTIONS);
  const leadershipBuyIn = pickAllowed(input.leadershipBuyIn, LEADERSHIP_BUY_IN_OPTIONS);
  const firstWorkflow = cleanString(input.firstWorkflow, 1500);

  if (!fullName) {
    return { ok: false, error: "Please enter your full name." };
  }
  if (!workEmail || !EMAIL_PATTERN.test(workEmail)) {
    return { ok: false, error: "Please enter a valid work email." };
  }
  if (!company) {
    return { ok: false, error: "Please enter your company name." };
  }
  if (!companySize) {
    return { ok: false, error: "Please select your company size." };
  }
  if (!role) {
    return { ok: false, error: "Please enter your role." };
  }
  if (!hostingEnvironment) {
    return { ok: false, error: "Please select your target hosting environment." };
  }
  if (!christmasAccess) {
    return { ok: false, error: "Please share your Christmas point of contact and access readiness." };
  }
  if (!leadershipBuyIn) {
    return { ok: false, error: "Please indicate leadership buy-in status." };
  }

  return {
    ok: true,
    data: {
      fullName,
      workEmail,
      company,
      companySize,
      role,
      hostingEnvironment,
      christmasAccess,
      leadershipBuyIn,
      firstWorkflow,
    },
  };
}

export function formatChristmasApplicationSummary(
  data: ValidatedChristmasApplication,
  attribution: Record<string, string | undefined>,
  submittedAt: string,
) {
  const lines = [
    `Company: ${data.company}`,
    `Company size: ${data.companySize}`,
    `Applicant: ${data.fullName} <${data.workEmail}>`,
    `Role: ${data.role}`,
    `Hosting environment: ${data.hostingEnvironment}`,
    `Christmas POC & access: ${data.christmasAccess}`,
    `Leadership buy-in: ${data.leadershipBuyIn}`,
  ];
  if (data.firstWorkflow) {
    lines.push(`First team or workflow: ${data.firstWorkflow}`);
  }
  const utmEntries = Object.entries(attribution).filter(([, value]) => Boolean(value));
  if (utmEntries.length > 0) {
    lines.push(`Attribution: ${utmEntries.map(([key, value]) => `${key}=${value}`).join(", ")}`);
  }
  lines.push(`Submitted at: ${submittedAt}`);
  return lines.join("\n");
}
