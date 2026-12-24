"use client";

import { useEffect, useId, useState } from "react";
import { readLandingAttribution } from "../lib/attribution";
import { capturePosthogEvent } from "../lib/posthog-client";
import {
  CHRISTMAS_ACCESS_OPTIONS,
  COMPANY_SIZE_OPTIONS,
  HOSTING_ENVIRONMENT_OPTIONS,
  LEADERSHIP_BUY_IN_OPTIONS,
} from "../lib/christmas-rollout";

type FormState = "idle" | "loading" | "success" | "error";

type FormFields = {
  fullName: string;
  workEmail: string;
  company: string;
  companySize: string;
  role: string;
  hostingEnvironment: string;
  christmasAccess: string;
  leadershipBuyIn: string;
  firstWorkflow: string;
};

const initialFields: FormFields = {
  fullName: "",
  workEmail: "",
  company: "",
  companySize: "",
  role: "",
  hostingEnvironment: "",
  christmasAccess: "",
  leadershipBuyIn: "",
  firstWorkflow: "",
};

const fieldClassName =
  "min-h-11 w-full rounded-lg border border-[var(--lp-border)] bg-[var(--lp-page)] px-4 py-3 text-sm text-[var(--lp-ink)] placeholder:text-[var(--lp-muted)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lp-ink)] disabled:opacity-60";
const labelClassName = "mb-2 block text-sm font-medium text-[var(--lp-ink)]";
const failureMessage = "Your application could not be sent. Please try again or email ben@openworklabs.com.";

export function ChristmasRolloutForm() {
  const id = useId();
  const [fields, setFields] = useState<FormFields>(initialFields);
  const [website, setWebsite] = useState("");
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [state, setState] = useState<FormState>("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setHydrated(true);
  }, []);

  const setField = (key: keyof FormFields, value: string) => {
    setFields((current) => ({ ...current, [key]: value }));
  };

  const reset = () => {
    setFields(initialFields);
    setWebsite("");
    setStartedAt(Date.now());
    setState("idle");
    setErrorMsg("");
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setState("loading");
    setErrorMsg("");

    try {
      const response = await fetch("/api/christmas-apply", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...fields,
          website,
          startedAt,
          attribution: readLandingAttribution(),
        }),
      });

      if (!response.ok) {
        const raw: unknown = await response.json().catch(() => null);
        const message = raw && typeof raw === "object" ? Reflect.get(raw, "message") : undefined;
        const error = raw && typeof raw === "object" ? Reflect.get(raw, "error") : undefined;
        setState("error");
        setErrorMsg(
          typeof message === "string"
            ? message
            : typeof error === "string"
              ? error
              : failureMessage,
        );
        return;
      }

      capturePosthogEvent("christmas_rollout_applied", {
        source_path: window.location.pathname,
        company_size: fields.companySize,
        hosting_environment: fields.hostingEnvironment,
        leadership_buy_in: fields.leadershipBuyIn,
      });
      setState("success");
      setFields(initialFields);
    } catch {
      setState("error");
      setErrorMsg(failureMessage);
    }
  };

  return (
    <section
      id="apply"
      aria-labelledby={`${id}-heading`}
      className="scroll-mt-28 rounded-[20px] bg-white p-6 shadow-[0_0_0_1px_rgba(1,22,39,0.08),0_12px_24px_-16px_rgba(1,22,39,0.2)] md:p-8"
    >
      <h2
        id={`${id}-heading`}
        className="text-[20px] font-medium tracking-[-0.015em] text-[var(--lp-ink)]"
      >
        Apply for the Christmas self-hosted rollout
      </h2>
      <p className="mt-2 text-sm leading-relaxed text-[var(--lp-body)]">
        Takes about two minutes. We are selecting 3-5 teams for two weeks of hands-on setup over Christmas followed by a free 60-day trial.
      </p>

      <p role="status" aria-atomic="true" className="mt-4 text-sm font-medium leading-relaxed text-[var(--lp-ink)]">
        {state === "success"
          ? "Application received. Ben will review your details and follow up directly by email."
          : state === "loading"
            ? "Submitting your application..."
            : ""}
      </p>
      <p role="alert" aria-atomic="true" className="mt-2 text-sm leading-relaxed text-red-700">
        {state === "error" ? errorMsg : ""}
      </p>

      {state === "success" ? (
        <button
          type="button"
          onClick={reset}
          className="mt-4 min-h-11 rounded-lg px-3 text-sm font-medium text-[var(--lp-ink)] underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lp-ink)]"
        >
          Submit another application
        </button>
      ) : (
        <form
          className="mt-6 space-y-5"
          onSubmit={handleSubmit}
          aria-busy={state === "loading"}
        >
          <div className="hidden" aria-hidden="true">
            <label htmlFor={`${id}-website`}>Website</label>
            <input
              id={`${id}-website`}
              name="website"
              value={website}
              onChange={(event) => setWebsite(event.target.value)}
              autoComplete="off"
              tabIndex={-1}
            />
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label htmlFor={`${id}-full-name`} className={labelClassName}>
                Full name
              </label>
              <input
                id={`${id}-full-name`}
                name="fullName"
                value={fields.fullName}
                onChange={(event) => setField("fullName", event.target.value)}
                placeholder="Jane Doe"
                className={fieldClassName}
                autoComplete="name"
                required
                type="text"
                disabled={state === "loading"}
              />
            </div>

            <div>
              <label htmlFor={`${id}-work-email`} className={labelClassName}>
                Work email
              </label>
              <input
                id={`${id}-work-email`}
                name="workEmail"
                value={fields.workEmail}
                onChange={(event) => setField("workEmail", event.target.value)}
                placeholder="jane@company.com"
                className={fieldClassName}
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                required
                type="email"
                disabled={state === "loading"}
              />
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label htmlFor={`${id}-company`} className={labelClassName}>
                Company
              </label>
              <input
                id={`${id}-company`}
                name="company"
                value={fields.company}
                onChange={(event) => setField("company", event.target.value)}
                placeholder="Acme Corp"
                className={fieldClassName}
                autoComplete="organization"
                required
                type="text"
                disabled={state === "loading"}
              />
            </div>

            <div>
              <label htmlFor={`${id}-company-size`} className={labelClassName}>
                Company size
              </label>
              <select
                id={`${id}-company-size`}
                name="companySize"
                value={fields.companySize}
                onChange={(event) => setField("companySize", event.target.value)}
                className={fieldClassName}
                required
                disabled={state === "loading"}
              >
                <option value="">Select company size</option>
                {COMPANY_SIZE_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option} employees
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label htmlFor={`${id}-role`} className={labelClassName}>
                Your role
              </label>
              <input
                id={`${id}-role`}
                name="role"
                value={fields.role}
                onChange={(event) => setField("role", event.target.value)}
                placeholder="Head of IT, VP Engineering, AI Lead"
                className={fieldClassName}
                autoComplete="organization-title"
                required
                type="text"
                disabled={state === "loading"}
              />
            </div>

            <div>
              <label htmlFor={`${id}-hosting`} className={labelClassName}>
                Where do you want OpenWork hosted?
              </label>
              <select
                id={`${id}-hosting`}
                name="hostingEnvironment"
                value={fields.hostingEnvironment}
                onChange={(event) => setField("hostingEnvironment", event.target.value)}
                className={fieldClassName}
                required
                disabled={state === "loading"}
              >
                <option value="">Select hosting environment</option>
                {HOSTING_ENVIRONMENT_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label htmlFor={`${id}-access`} className={labelClassName}>
                Christmas point of contact and onboarding access
              </label>
              <select
                id={`${id}-access`}
                name="christmasAccess"
                value={fields.christmasAccess}
                onChange={(event) => setField("christmasAccess", event.target.value)}
                className={fieldClassName}
                required
                disabled={state === "loading"}
              >
                <option value="">Select readiness</option>
                {CHRISTMAS_ACCESS_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor={`${id}-buy-in`} className={labelClassName}>
                Does leadership have buy-in?
              </label>
              <select
                id={`${id}-buy-in`}
                name="leadershipBuyIn"
                value={fields.leadershipBuyIn}
                onChange={(event) => setField("leadershipBuyIn", event.target.value)}
                className={fieldClassName}
                required
                disabled={state === "loading"}
              >
                <option value="">Select buy-in status</option>
                {LEADERSHIP_BUY_IN_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor={`${id}-workflow`} className={labelClassName}>
              First team or workflow you want live (optional)
            </label>
            <textarea
              id={`${id}-workflow`}
              name="firstWorkflow"
              value={fields.firstWorkflow}
              onChange={(event) => setField("firstWorkflow", event.target.value)}
              placeholder="Share which team, model provider, or internal tools you want connected first."
              className={`${fieldClassName} min-h-28`}
              disabled={state === "loading"}
            />
          </div>

          <button
            type="submit"
            disabled={!hydrated || state === "loading"}
            className="doc-button min-h-11 w-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lp-ink)] disabled:opacity-60 sm:w-auto"
          >
            {state === "loading" ? "Submitting..." : "Submit application"}
          </button>
        </form>
      )}
    </section>
  );
}
