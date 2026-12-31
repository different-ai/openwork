import { expect, test } from "bun:test";
import { audienceAccess, canShareConnection, connectionAudience, emptyLibraryAudience, libraryAudienceName } from "../src/react-app/domains/settings/library-sharing";

const directory = { currentMemberId: "me", members: [{ id: "me", name: "Me", email: null }, { id: "ana", name: "Ana", email: null }], teams: [{ id: "design", name: "Design", memberIds: ["me", "ana"] }] };

test("a connector's saved access round-trips without listing its owner as someone it is shared with", () => {
  const access = { orgWide: false, memberIds: ["me", "ana"], teamIds: ["design"] };
  const audience = connectionAudience(access, directory);
  expect(audience.people.map((person) => person.id)).toEqual(["ana"]);
  expect(libraryAudienceName(audience)).toContain("Design");
  expect(audienceAccess(audience, "me")).toEqual(access);
  expect(audienceAccess(emptyLibraryAudience, "me")).toEqual({ orgWide: false, memberIds: ["me"], teamIds: [] });
});

test("a connector can be shared only by its creator and never with a shared sign-in", () => {
  const connection = { createdByYou: true, access: { orgWide: false, memberIds: ["me"], teamIds: [] }, authType: "oauth", credentialMode: "per_member" } as const;
  expect(canShareConnection(connection)).toBe(true);
  expect(canShareConnection({ ...connection, createdByYou: false })).toBe(false);
  expect(canShareConnection({ ...connection, credentialMode: "shared" })).toBe(false);
  expect(canShareConnection({ ...connection, authType: "apikey", credentialMode: "shared" })).toBe(false);
});
