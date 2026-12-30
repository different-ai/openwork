/** @jsxImportSource react */
import type { Ref } from "react";
import { Blocks, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ModuleControls, ModuleSlot } from "@/react-app/kernel/modules/controls";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import type { ArtifactGroup, ArtifactRow } from "./artifacts-workspace";

type GalleryProps = {
  active: boolean;
  layout?: "grid" | "list";
  showLayoutControls: boolean;
  searchHint?: string;
  searchInput: Ref<HTMLInputElement>;
  search: string;
  onSearch: (search: string) => void;
  loading: boolean;
  hasRows: boolean;
  groups: ArtifactGroup[];
  selected: ArtifactRow | null;
  detailVisible: boolean;
  onSelect: (row: ArtifactRow) => void;
  creating: boolean;
  onCreate: () => void;
};

export function ArtifactGallery({ active, layout, showLayoutControls, searchHint, searchInput, search, onSearch,
  loading, hasRows, groups, selected, detailVisible, onSelect, creating, onCreate }: GalleryProps) {
  const grid = layout === "grid";
  const searching = search.trim().length > 0;
  const count = groups.reduce((total, group) => total + group.rows.length, 0);
  return (
    <section data-public-ui="artifacts" aria-label="Artifacts" data-artifacts-layout={layout} className={`w-full min-w-0 shrink-0 overflow-y-auto p-5 md:w-80 md:border-r ${selected && detailVisible ? "hidden md:block" : ""}`}>
      <PublicPart path="artifacts.gallery.toolbar" value={{ grid, searching, layoutControls: showLayoutControls }}>
        <ModuleSlot target="artifacts.search" surface="artifacts" active={active}>
          <PublicPart path="artifacts.gallery.search" value={{ placeholder: searchHint ?? "Search artifacts", searching }}>
            {({ placeholder }) => <Input ref={searchInput} data-public-ui="artifacts.search" aria-label="Search artifacts" placeholder={placeholder}
              value={search} onChange={(event) => onSearch(event.target.value)} className="mb-5" />}
          </PublicPart>
        </ModuleSlot>
        {showLayoutControls ? <div className="mb-3 flex flex-wrap items-center gap-2 empty:hidden"><ModuleControls surface="artifacts" /></div> : null}
      </PublicPart>
      <PublicPart path="artifacts.gallery.collection" value={{ grid, count, searching, loading }}>
        {loading && !hasRows ? <div role="status" aria-label="Loading artifacts" className="space-y-3">
          <Skeleton className="h-4 w-20" />
          {grid ? <div className="grid grid-cols-2 gap-2">{[0, 1, 2].map((item) => <Skeleton key={item} className="h-16 w-full" />)}</div>
            : [0, 1, 2].map((item) => <Skeleton key={item} className="h-11 w-full" />)}
        </div> : null}
        {groups.map((group) => group.rows.length ? (
          <PublicPart key={group.title} path="artifacts.gallery.collection.group" value={{ grid, group: group.title, count: group.rows.length, label: group.title }}>
            {({ label }) => <section aria-label={label} className="mb-6">
              <h2 className="mb-2 text-xs font-medium text-muted-foreground">{label}</h2>
              <ul className={grid ? "grid grid-cols-2 gap-2" : "divide-y divide-border border-y border-border"}>
                {group.rows.map((row) => {
                  const current = selected?.id === row.id;
                  return <li key={row.id} className={grid ? "min-w-0" : undefined}>
                    <PublicPart path="artifacts.gallery.collection.row" value={{ Icon: Blocks, grid, kind: row.kind, selected: current, pinned: row.pinned }}>
                      {({ Icon }) => <Button variant="ghost" aria-label={`Open ${row.title}`} aria-current={current ? "true" : undefined} onClick={() => onSelect(row)} className={`w-full px-3 text-left font-normal ${grid ? "h-16 flex-col items-start justify-center gap-1 border border-border" : "h-11 justify-start gap-3 rounded-none"} ${current ? "bg-muted" : ""}`}>
                        <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                        <span className={grid ? "w-full truncate" : "min-w-0 flex-1 truncate"} title={grid ? row.title : undefined}>{row.title}</span>
                        {!grid ? <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" /> : null}
                      </Button>}
                    </PublicPart>
                  </li>;
                })}
              </ul>
            </section>}
          </PublicPart>
        ) : null)}
        {!loading && !count ? <div className="py-12 text-center">
          <PublicPart path="artifacts.gallery.collection.empty" value={{ label: hasRows ? "No artifacts match your search." : "No artifacts yet.", filtered: hasRows }}>
            {({ label }) => <p className="text-sm text-muted-foreground">{label}</p>}
          </PublicPart>
          {!hasRows ? <PublicPart path="artifacts.gallery.collection.create" value={{ label: "Create an artifact", disabled: creating }}>
            {({ label }) => <Button variant="ghost" size="sm" className="mt-3" disabled={creating} onClick={onCreate}>{label}</Button>}
          </PublicPart> : null}
        </div> : null}
      </PublicPart>
    </section>
  );
}
