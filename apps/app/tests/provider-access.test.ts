import { expect, test } from "bun:test";
import { emptyLibraryAudience, type LibraryAudience } from "../src/react-app/domains/settings/library-sharing";
import { providerAccess } from "../src/react-app/domains/settings/provider-share/provider-access";

const directory = {
  currentMemberId: "owner",
  members: [
    { id: "owner", name: "Owner", email: null },
    { id: "reader", name: "Reader", email: null },
  ],
  teams: [{ id: "design", name: "Design", memberIds: ["reader"] }],
};
const design: LibraryAudience = {
  ...emptyLibraryAudience,
  teams: [{ id: "design", name: "Design", peopleCount: 1, grantId: null }],
};
const withPerson: LibraryAudience = { ...design, people: [{ id: "owner", name: "Owner", grantId: null }] };

test("a blank audience or no selected model is not a grant to everyone or every model", () => {
  expect(providerAccess(emptyLibraryAudience, ["tested"], directory)).toBeNull();
  expect(providerAccess(design, [], directory)).toBeNull();
  expect(providerAccess({ ...design, orgWide: true }, [], directory)).toBeNull();
});

test("team access is exact and does not silently include the provider creator", () => {
  expect(providerAccess(design, ["tested"], directory)).toEqual({
    includesMe: false,
    grants: { allMembers: false, memberIds: [], teamIds: ["design"], modelIds: ["tested"] },
  });
  expect(providerAccess(design, ["tested"], { ...directory, currentMemberId: "reader" })?.includesMe).toBe(true);
  expect(providerAccess(withPerson, ["tested", "other"], directory)).toEqual({
    includesMe: true,
    grants: { allMembers: false, memberIds: ["owner"], teamIds: ["design"], modelIds: ["tested", "other"] },
  });
});

test("a missing or stale directory cannot broaden an explicit selection", () => {
  expect(providerAccess(design, ["tested"])).toBeNull();
  expect(providerAccess(design, ["tested"], { ...directory, teams: [] })).toBeNull();
  expect(providerAccess(withPerson, ["tested"], { ...directory, members: [] })).toBeNull();
});

test("Everyone ignores hidden choices, independently of the model selection", () => {
  expect(providerAccess({ ...withPerson, orgWide: true }, ["tested"], directory)?.grants).toEqual({
    allMembers: true,
    teamIds: [],
    memberIds: [],
    modelIds: ["tested"],
  });
  expect(providerAccess(design, "all", directory)?.grants).toEqual({
    allMembers: false,
    teamIds: ["design"],
    memberIds: [],
    modelIds: "all",
  });
});
