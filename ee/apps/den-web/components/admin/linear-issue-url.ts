import { z } from "zod";

const httpSchemeWithoutColon = /^https?$/;

export const linearIssueUrlSchema = z.url({ protocol: httpSchemeWithoutColon }).nullish();
