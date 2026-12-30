declare module "openwork-dashboard-release" {
  type Catalog = Omit<import("@openwork/ui/modules").Release, "digest">;
  const load: null | { (app: string): Promise<Catalog>; catalog?: Catalog };
  export default load;
}
