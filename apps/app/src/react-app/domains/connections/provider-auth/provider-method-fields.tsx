/** @jsxImportSource react */
import { useId } from "react";
import { Label } from "@/components/ui/label";
import { t } from "@/i18n";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TextInput } from "../../../design-system/text-input";
import type { ProviderAnswers, ProviderField } from "./provider-methods";

export function ProviderMethodFields(props: {
  fields: ProviderField[];
  answer: ProviderAnswers;
  onChange: (key: string, value: ProviderAnswers[string]) => void;
}) {
  const formId = useId();
  return props.fields.map((field, index) => {
    const label = field.title || field.key;
    const value = props.answer[field.key];
    const change = (value: ProviderAnswers[string]) => props.onChange(field.key, value);
    if (field.type === "external") {
      if (!field.url || !/^https?:\/\//i.test(field.url)) return null;
      return <a key={field.key} className="text-sm underline" href={field.url} target="_blank" rel="noopener noreferrer">{label}</a>;
    }
    if (field.type === "boolean" || (field.options && !field.custom)) {
      const multiple = field.type === "multiselect";
      const id = `${formId}-${index}`;
      const options = field.type === "boolean" ? [{ value: "true", label: t("provider_setup.field_yes") }, { value: "false", label: t("provider_setup.field_no") }] : field.options ?? [];
      const placeholder = t("provider_setup.field_select");
      const items = multiple ? options : [{ value: "", label: placeholder }, ...options];
      return <div key={field.key} className="space-y-1 text-xs font-medium">
        <Label htmlFor={id} className="text-xs">{label}</Label>
        <Select<string, boolean> items={items} multiple={multiple} required={field.required}
          value={multiple ? Array.isArray(value) ? value : [] : String(value ?? "")}
          onValueChange={next => {
            if (Array.isArray(next)) change(options.filter(option => next.includes(option.value)).map(option => option.value));
            else change(field.type === "boolean" && next ? next === "true" : next ?? "");
          }}>
          <SelectTrigger id={id} aria-required={field.required} aria-describedby={field.description ? `${id}-hint` : undefined}
            className="w-full rounded-lg border-dls-border bg-dls-surface">
            <SelectValue placeholder={placeholder} />
          </SelectTrigger>
          <SelectContent>{items.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
        </Select>
        {field.description && <span id={`${id}-hint`} className="text-muted-foreground">{field.description}</span>}
      </div>;
    }
    if (field.type === "multiselect") {
      return <TextInput key={field.key} label={label} hint={field.description || t("provider_setup.field_separate_choices")}
        value={Array.isArray(value) ? value.join(",") : ""} onChange={event => change(event.currentTarget.value.split(","))} />;
    }
    const numeric = field.type === "integer" || field.type === "number";
    const list = field.options?.length ? `provider-choices-${field.key}` : undefined;
    return <div key={field.key}>
      <TextInput label={label} hint={field.description} placeholder={field.placeholder} required={field.required}
        type={numeric ? "number" : "text"} min={field.minimum} max={field.maximum} step={field.type === "integer" ? 1 : "any"}
        minLength={field.minLength} maxLength={field.maxLength} value={String(value ?? "")} list={list}
        onChange={event => change(numeric && event.currentTarget.value ? event.currentTarget.valueAsNumber : event.currentTarget.value)} />
      {list && <datalist id={list}>{field.options?.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</datalist>}
    </div>;
  });
}
