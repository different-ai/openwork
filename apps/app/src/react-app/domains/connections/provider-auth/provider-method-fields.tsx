/** @jsxImportSource react */
import { TextInput } from "../../../design-system/text-input";
import type { ProviderAnswers, ProviderField } from "./provider-methods";

const selectClass = "block w-full rounded-lg border border-dls-border bg-dls-surface px-3 py-2 text-sm";

export function ProviderMethodFields(props: {
  fields: ProviderField[];
  answer: ProviderAnswers;
  onChange: (key: string, value: ProviderAnswers[string]) => void;
}) {
  return props.fields.map(field => {
    const label = field.title || field.key;
    const value = props.answer[field.key];
    const change = (value: ProviderAnswers[string]) => props.onChange(field.key, value);
    if (field.type === "external") {
      if (!field.url || !/^https?:\/\//i.test(field.url)) return null;
      return <a key={field.key} className="text-sm underline" href={field.url} target="_blank" rel="noopener noreferrer">{label}</a>;
    }
    if (field.type === "boolean" || (field.options && !field.custom)) {
      const multiple = field.type === "multiselect";
      const options = field.type === "boolean" ? [{ value: "true", label: "Yes" }, { value: "false", label: "No" }] : field.options;
      return <label key={field.key} className="block space-y-1 text-xs font-medium">
        <span>{label}</span>
        <select className={selectClass} multiple={multiple} required={field.required}
          value={multiple ? Array.isArray(value) ? value : [] : String(value ?? "")}
          onChange={event => {
            const input = event.currentTarget;
            if (multiple) change(Array.from(input.selectedOptions, option => option.value));
            else change(field.type === "boolean" && input.value !== "" ? input.value === "true" : input.value);
          }}>
          {!multiple && <option value="">Select an option</option>}
          {options?.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        {field.description && <span className="text-muted-foreground">{field.description}</span>}
      </label>;
    }
    if (field.type === "multiselect") {
      return <TextInput key={field.key} label={label} hint={field.description || "Separate choices with commas."}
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
