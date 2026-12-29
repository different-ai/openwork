import { apiText, authHeaders, rawRequest } from "../api.ts"
import { bootstrapProfile, chosenProfileName, DEFAULT_API_URL, normalizeBaseUrl, readStore, resolveCommandSession, writeStore, type Session } from "../config.ts"
import { endSession, myOrganizations, noArgs, oneArg, organizationByIdOrSlug, signInToProfile, type Context } from "../context.ts"
import { desktopSession } from "../desktop-session.ts"
import { parseUser } from "../den.ts"
import { pollDeviceLogin, startDeviceLogin } from "../device-login.ts"
import { CliError } from "../io.ts"
import { emit, table } from "../output.ts"
import { signInLine, signInState, STALE_SIGN_IN_HINT } from "../sign-in-state.ts"

function refuseEnvironmentCredential(context: Context): void {
  for (const name of ["OPENWORK_API_KEY", "OPENWORK_API_TOKEN"] as const) {
    if (context.io.env[name]?.trim()) throw new CliError("environment_credential", `${name} is set and takes priority over profiles. Unset it to manage profiles.`)
  }
}

export async function login(context: Context): Promise<void> {
  const { start, poll, wait } = context.flags
  if ((start || poll !== undefined) && context.args.length) throw new CliError("usage", "`openwork auth login` takes options only. Pass the device code as the value of --poll.")
  noArgs(context)
  if (start && poll !== undefined) throw new CliError("usage", "Use either --start or --poll, not both.")
  if (wait !== undefined && poll === undefined) throw new CliError("usage", "Use --wait only with --poll.")
  if (poll !== undefined && !poll.trim()) throw new CliError("usage", "Pass the device code from --start to --poll.")
  if (wait !== undefined && (!/^\d+$/.test(wait) || Number(wait) > 900)) throw new CliError("usage", "Pass a whole number of seconds from 0 to 900 to --wait.")
  if ((start || poll !== undefined) && context.flags.dryRun) throw new CliError("usage", "--start and --poll have no dry run. Leave out --dry-run.")
  refuseEnvironmentCredential(context)
  const store = readStore(context.io)
  const name = chosenProfileName(context.io, store, context.flags.profile) ?? "default"
  const existing = store.profiles[name]
  const baseUrl = normalizeBaseUrl(context.flags.baseUrl || existing?.baseUrl || context.io.env.OPENWORK_API_URL || DEFAULT_API_URL)

  if (poll === undefined && existing && !context.flags.force && existing.baseUrl === baseUrl) {
    const session: Session = { baseUrl, auth: { kind: "token", value: existing.accessToken }, orgId: null, requestedOrg: null, source: "profile", profile: name }
    const me = await rawRequest(context.io, baseUrl, "/v1/me", { headers: authHeaders(session) })
    if (me.status === 200) {
      const signIn = await signInState(context.io, { ...session, orgId: existing.orgId }, me)
      const hint = signIn.state === "needs_sign_in" ? STALE_SIGN_IN_HINT : undefined
      emit(context.io, context.json, { profile: name, user: existing.user, alreadySignedIn: true, signIn, hint },
        `Already signed in as ${existing.user.email} (profile ${name}). ${hint ?? "Pass --force to sign in again."}`)
      return
    }
  }

  if (!start && poll === undefined && !context.flags.force && !context.flags.baseUrl &&
      !chosenProfileName(context.io, store, context.flags.profile) && !existing && !bootstrapProfile(context.io)) {
    const desktop = await desktopSession(context.io, null)
    if (desktop) {
      const me = await rawRequest(context.io, desktop.baseUrl, "/v1/me", { headers: authHeaders(desktop) })
      if (me.status === 200) {
        const user = parseUser(me.body)
        const signIn = await signInState(context.io, desktop, me)
        if (store.desktopDisabled) {
          delete store.desktopDisabled
          writeStore(context.io, store)
        }
        emit(context.io, context.json, { profile: null, credential: "desktop", user, alreadySignedIn: true, signIn, baseUrl: desktop.baseUrl },
          `Already signed in as ${user.email} through OpenWork Desktop. ${signInLine(signIn)}`)
        return
      }
    }
  }

  if (start) {
    const started = await startDeviceLogin(context.io, baseUrl)
    const verificationUriComplete = typeof started.verificationUriComplete === "string" ? started.verificationUriComplete : undefined
    const verificationUri = typeof started.verificationUri === "string" ? started.verificationUri : verificationUriComplete
    if (!verificationUri) throw new CliError("sign_in_failed", "The API did not provide a sign-in link. Run `openwork auth login --start` again.")
    const sameTarget = `${context.flags.profile ? ` --profile ${context.flags.profile}` : ""}${context.flags.baseUrl ? ` --base-url ${baseUrl}` : ""}`
    const next = `openwork auth login --poll ${started.deviceCode}${sameTarget}`
    emit(context.io, context.json, {
      verificationUri,
      verificationUriComplete,
      userCode: started.userCode,
      deviceCode: started.deviceCode,
      expiresIn: started.expiresIn,
      expiresAt: new Date(started.deadline).toISOString(),
      interval: started.interval,
      profile: name,
      baseUrl,
      next,
    }, `Open this link to sign in:\n\n  ${verificationUriComplete ?? verificationUri}\n\nand confirm the code ${started.userCode}. Then run:\n\n  ${next}`)
    return
  }

  const granted = poll === undefined ? undefined : await pollDeviceLogin(context.io, baseUrl, poll, { waitSeconds: Number(wait ?? 60) })
  const profile = await signInToProfile(context, name, baseUrl, granted).catch((error: unknown) => {
    if (!granted) throw error
    throw new CliError("sign_in_failed", "Approval succeeded, but the sign-in could not be saved. Run `openwork auth login --start` to try again.")
  })
  emit(context.io, context.json, { profile: name, user: profile.user, organization: profile.orgId ? { id: profile.orgId, slug: profile.orgSlug } : null, baseUrl },
    `Signed in as ${profile.user.email} (profile ${name})${profile.orgSlug ? `, organization ${profile.orgSlug}` : ""}.`)
}

export async function logout(context: Context): Promise<void> {
  noArgs(context)
  refuseEnvironmentCredential(context)
  const store = readStore(context.io)
  const name = chosenProfileName(context.io, store, context.flags.profile)
  const profile = name ? store.profiles[name] : undefined
  if (!name || !profile) {
    if (!name && !store.desktopDisabled && !bootstrapProfile(context.io) && await desktopSession(context.io, null)) {
      store.desktopDisabled = true
      writeStore(context.io, store)
      emit(context.io, context.json, { signedOut: true, credential: "desktop", sessionEnded: false }, "Disconnected from Desktop. Desktop is still signed in.")
      return
    }
    emit(context.io, context.json, { signedOut: false }, "Not signed in.")
    return
  }
  const ended = await endSession(context, profile.baseUrl, profile.accessToken)
  delete store.profiles[name]
  if (!context.io.env.OPENWORK_CONFIG_DIR) store.desktopDisabled = true
  if (store.active === name) store.active = Object.keys(store.profiles)[0] ?? null
  writeStore(context.io, store)
  emit(context.io, context.json, { signedOut: true, profile: name, sessionEnded: ended }, `Signed out of profile ${name}.`)
}

export async function whoami(context: Context): Promise<void> {
  noArgs(context)
  const session = await resolveCommandSession(context.io, context.flags)
  const me = await apiText(context.io, session, "/v1/me")
  let body: unknown
  try {
    body = JSON.parse(me.text)
  } catch {
    throw new CliError("unexpected_response", "The API did not return sign-in information. Run `openwork auth whoami` again.")
  }
  const user = parseUser(body)
  const orgs = await myOrganizations(context, session)
  const org = session.requestedOrg
    ? organizationByIdOrSlug(orgs, session, session.requestedOrg)
    : orgs.orgs.find((candidate) => candidate.id === (session.orgId ?? orgs.activeOrgId)) ?? null
  const signIn = await signInState(context.io, { ...session, orgId: org?.id ?? session.orgId }, { body, headers: me.headers })
  const result = {
    user,
    organization: org ? { id: org.id, name: org.name, slug: org.slug, role: org.role } : null,
    credential: session.source,
    profile: session.profile,
    baseUrl: session.baseUrl,
    signIn,
  }
  emit(context.io, context.json, result, [
    `Signed in as ${user.email}`,
    `Organization: ${org ? `${org.name} (${org.slug}), role ${org.role}` : "none"}`,
    `Credential:   ${session.profile ? `profile ${session.profile}` : session.source}`,
    `API:          ${session.baseUrl}`,
    signInLine(signIn),
  ].join("\n"))
}

export async function list(context: Context): Promise<void> {
  noArgs(context)
  const store = readStore(context.io)
  const active = chosenProfileName(context.io, store, context.flags.profile)
  const profiles = Object.entries(store.profiles).map(([name, profile]) => ({
    name,
    active: name === active,
    email: profile.user.email,
    organization: profile.orgSlug ?? profile.orgId,
    baseUrl: profile.baseUrl,
    expiresAt: profile.expiresAt,
  }))
  if (!profiles.length && !active && !store.desktopDisabled && !bootstrapProfile(context.io) &&
      !context.io.env.OPENWORK_API_TOKEN && !context.io.env.OPENWORK_API_KEY && await desktopSession(context.io, null)) {
    emit(context.io, context.json, { profiles, credential: "desktop" }, "Using OpenWork Desktop. No saved CLI profiles.")
    return
  }
  emit(context.io, context.json, { profiles }, profiles.length
    ? table(["", "PROFILE", "EMAIL", "ORGANIZATION", "API"], profiles.map((profile) => [profile.active ? "*" : " ", profile.name, profile.email, profile.organization, profile.baseUrl]))
    : "No profiles. Run `openwork auth login`.")
}

export async function switchProfile(context: Context): Promise<void> {
  const name = oneArg(context, "profile name")
  const store = readStore(context.io)
  if (!store.profiles[name]) throw new CliError("unknown_profile", `There is no profile named "${name}". Run \`openwork auth list\` to see them.`)
  store.active = name
  writeStore(context.io, store)
  emit(context.io, context.json, { active: name }, `Now using profile ${name}.`)
}
