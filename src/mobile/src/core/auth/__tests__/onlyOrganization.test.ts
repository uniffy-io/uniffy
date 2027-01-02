import { create } from "@bufbuild/protobuf";
import { ListMyOrganizationsResponseSchema } from "@uniffy/proto/organizations/v1/organizations_pb";
import { expect, it } from "vitest";
import { onlyOrganization } from "@core/auth/onlyOrganization";

const acme = { organization: { id: "1", slug: "acme", name: "Acme" } };
const globex = { organization: { id: "2", slug: "globex", name: "Globex" } };
const mine = (organizations: object[]) =>
  create(ListMyOrganizationsResponseSchema, { organizations } as never);

it("names the organization of a person who has one", () => {
  expect(onlyOrganization(mine([acme]))).toEqual({ id: "1", slug: "acme" });
});

it("leaves the choice to the person otherwise", () => {
  expect(onlyOrganization(mine([]))).toBeNull();
  expect(onlyOrganization(mine([acme, globex]))).toBeNull();
  expect(onlyOrganization(mine([{ ...acme, suspended: true }]))).toBeNull();
});
