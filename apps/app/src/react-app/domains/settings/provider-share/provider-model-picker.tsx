import { useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import type { ModelSelection } from "./provider-access";

type Model = { id: string; name: string };

export function ProviderModelPicker({
  models,
  tested,
  selection,
  onChange,
  disabled,
}: {
  models: Model[];
  tested: Model;
  selection: ModelSelection;
  onChange: (value: ModelSelection) => void;
  disabled: boolean;
}) {
  const [query, setQuery] = useState("");
  const selected = selection === "all" ? [] : selection;
  const label =
    selection === "all"
      ? "All supported models"
      : selected.length === 1
        ? models.find((model) => model.id === selected[0])?.name
        : selected.length
          ? `${selected.length} models`
          : "Choose models";
  const matches = models.filter((model) => `${model.name} ${model.id}`.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className="mt-5 flex flex-col gap-2">
      <span className="font-medium" id="provider-models-label">
        Models they can use
      </span>
      <Popover onOpenChange={() => setQuery("")}>
        <PopoverTrigger
          render={
            <Button
              variant="outline"
              disabled={disabled}
              aria-labelledby="provider-models-label provider-models-value"
              className="w-full justify-between"
            />
          }
        >
          <span id="provider-models-value" className="truncate">
            {label}
          </span>
          <ChevronDown className="text-muted-foreground" />
        </PopoverTrigger>
        <PopoverContent className="w-(--anchor-width) gap-1 rounded-xl p-2" align="start">
          <label className="flex items-center justify-between gap-2 p-2 font-medium">
            All supported models
            <Switch
              size="sm"
              aria-label="All supported models"
              checked={selection === "all"}
              onCheckedChange={(all) => onChange(all ? "all" : [tested.id])}
            />
          </label>
          {selection === "all" ? (
            <p className="px-2 pb-2 text-xs text-muted-foreground">Includes new models as they become available.</p>
          ) : (
            <>
              <div className="relative">
                <Input
                  autoFocus
                  aria-label="Search models"
                  placeholder="Search models"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="pl-8"
                />
                <Search aria-hidden className="absolute left-2 top-2.5 size-4 text-muted-foreground" />
              </div>
              <div className="max-h-52 min-h-0 overflow-y-auto overscroll-contain">
                {matches.map((model) => (
                  <label key={model.id} className="flex cursor-pointer items-center gap-2 rounded-lg p-2 hover:bg-muted">
                    <Checkbox
                      aria-label={model.name}
                      checked={selected.includes(model.id)}
                      disabled={selected.length >= 500 && !selected.includes(model.id)}
                      onCheckedChange={(checked) =>
                        onChange(checked ? [...selected, model.id] : selected.filter((id) => id !== model.id))
                      }
                    />
                    <span className="min-w-0 flex-1 truncate" title={model.id}>
                      {model.name}
                    </span>
                    {model.id === tested.id ? (
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        <Check className="size-3" />
                        Tested
                      </span>
                    ) : null}
                  </label>
                ))}
                {!matches.length ? <p className="p-2 text-muted-foreground">No matching models.</p> : null}
              </div>
            </>
          )}
        </PopoverContent>
      </Popover>
      {selection === "all" ? (
        <p className="text-xs text-muted-foreground">Includes current and future supported models.</p>
      ) : selected.length > 1 ? (
        <p className="max-h-20 overflow-y-auto text-xs text-muted-foreground">
          {models
            .filter((model) => selected.includes(model.id))
            .map((model) => model.name)
            .join(", ")}
        </p>
      ) : null}
    </div>
  );
}
