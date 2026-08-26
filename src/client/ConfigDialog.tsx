import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ConfigValueType } from "../domain/config";
import { ApiError, requestApi } from "./api";
import type { ConfigSummary } from "./types";

interface Props {
  config?: ConfigSummary;
  groupId: string;
  production: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}

type Fields = Record<string, string[]>;
const TYPES: ConfigValueType[] = ["boolean", "string", "integer", "number", "json"];
const KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const NUMBER_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const INTEGER_PATTERN = /^-?(?:0|[1-9]\d*)$/;

function slugify(value: string): string {
  return value.toLocaleLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 64);
}

function editorValue(value: unknown, type: ConfigValueType): string {
  if (type === "json") return JSON.stringify(value, null, 2);
  return String(value);
}

function parseTypedValue(type: ConfigValueType, source: string): { value?: unknown; error?: string } {
  if (type === "string") return { value: source };
  if (type === "boolean") return source === "true" || source === "false" ? { value: source === "true" } : { error: "Choose true or false." };
  if (type === "integer") {
    if (!INTEGER_PATTERN.test(source)) return { error: "Enter a whole number without extra characters." };
    const value = Number(source);
    return Number.isSafeInteger(value) ? { value } : { error: "Enter a whole number within JavaScript’s safe integer range." };
  }
  if (type === "number") {
    if (!NUMBER_PATTERN.test(source)) return { error: "Enter a decimal number without extra characters." };
    const value = Number(source);
    return Number.isFinite(value) ? { value } : { error: "Enter a finite number." };
  }
  try { return { value: JSON.parse(source) as unknown }; }
  catch { return { error: "Enter valid JSON." }; }
}

function ErrorText({ id, errors }: { id: string; errors?: string[] }) {
  return errors?.length ? <p className="field-error" id={id}>{errors.join(" ")}</p> : null;
}

export function ConfigDialog({ config, groupId, production, onClose, onSaved }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const editing = config !== undefined;
  const [name, setName] = useState(config?.name ?? "");
  const [key, setKey] = useState(config?.key ?? "");
  const [keyEdited, setKeyEdited] = useState(editing);
  const [description, setDescription] = useState(config?.description ?? "");
  const [type, setType] = useState<ConfigValueType>(config?.valueType ?? "boolean");
  const [enabled, setEnabled] = useState(config?.enabled ?? true);
  const [value, setValue] = useState(config ? editorValue(config.value, config.valueType) : "true");
  const [offValue, setOffValue] = useState(config ? editorValue(config.offValue, config.valueType) : "false");
  const [ownerTeam, setOwnerTeam] = useState(config?.ownerTeam ?? "");
  const [tags, setTags] = useState(config?.tags.join(", ") ?? "");
  const [status, setStatus] = useState<"active" | "archived">(config?.status ?? "active");
  const [productionConfirmed, setProductionConfirmed] = useState(false);
  const [errors, setErrors] = useState<Fields>({});
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialog && !dialog.open) dialog.showModal();
    return () => returnFocusRef.current?.focus();
  }, []);

  function changeType(next: ConfigValueType) {
    setType(next);
    if (next === "boolean") { setValue("true"); setOffValue("false"); }
    else if (next === "json") { setValue("{}"); setOffValue("{}"); }
    else { setValue(""); setOffValue(""); }
    setErrors((current) => ({ ...current, value: [], offValue: [] }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextErrors: Fields = {};
    if (!name.trim()) nextErrors.name = ["Name is required."];
    if (!KEY_PATTERN.test(key)) nextErrors.key = ["Use lowercase letters, numbers, and single hyphens."];
    if (!KEY_PATTERN.test(ownerTeam)) nextErrors.ownerTeam = ["Use lowercase letters, numbers, and single hyphens."];
    const parsedValue = parseTypedValue(type, value);
    const parsedOff = parseTypedValue(type, offValue);
    if (parsedValue.error) nextErrors.value = [parsedValue.error];
    if (parsedOff.error) nextErrors.offValue = [parsedOff.error];
    const parsedTags = [...new Set(tags.split(",").map((tag) => tag.trim()).filter(Boolean))];
    if (parsedTags.some((tag) => !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(tag))) nextErrors.tags = ["Tags may use letters, numbers, periods, underscores, and hyphens."];
    if (production && !productionConfirmed) nextErrors.productionConfirmation = ["Confirm the production change before saving."];
    setErrors(nextErrors); setGeneralError(null);
    if (Object.keys(nextErrors).length > 0) {
      requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus());
      return;
    }

    setSaving(true);
    try {
      const common = { name: name.trim(), description: description.trim(), enabled, value: parsedValue.value, offValue: parsedOff.value, ownerTeam, tags: parsedTags };
      const headers = productionConfirmed ? { "X-Confirm-Production": "true" } : undefined;
      if (config) {
        await requestApi(`/api/configs/${encodeURIComponent(config.id)}`, { method: "PATCH", headers, body: JSON.stringify({ ...common, status, expectedVersion: config.version }) });
        onSaved(`${key} was updated.`);
      } else {
        await requestApi(`/api/config-groups/${encodeURIComponent(groupId)}/configs`, { method: "POST", headers, body: JSON.stringify({ ...common, key, valueType: type }) });
        onSaved(`${key} was created.`);
      }
    } catch (error) {
      if (error instanceof ApiError) {
        setErrors(error.fieldErrors); setGeneralError(error.message);
        requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus());
      }
      else setGeneralError("An unexpected error occurred while saving.");
      setSaving(false);
    }
  }

  const described = (field: string, hint?: string) => [hint, errors[field]?.length ? `${field}-error` : null].filter(Boolean).join(" ") || undefined;
  return <dialog ref={dialogRef} className="config-dialog" aria-labelledby="dialog-title" onClose={onClose} onCancel={(event) => { if (saving) event.preventDefault(); }}>
    <form onSubmit={(event) => void submit(event)}>
      <header className="dialog-header"><div><p className="eyebrow">{editing ? "Edit configuration" : "New configuration"}</p><h2 id="dialog-title">{editing ? config.name : "Create config"}</h2></div><button className="icon-button" type="button" aria-label="Close dialog" disabled={saving} onClick={() => dialogRef.current?.close()}>×</button></header>
      <div className="dialog-body">
        {generalError && <div className="dialog-error" role="alert"><strong>Couldn’t save config</strong><p>{generalError}</p></div>}
        <div className="form-grid">
          <div className="field"><label htmlFor="config-name">Display name</label><input autoFocus id="config-name" value={name} maxLength={100} aria-invalid={Boolean(errors.name)} aria-describedby={described("name")} onChange={(event) => { setName(event.target.value); if (!keyEdited) setKey(slugify(event.target.value)); }} /><ErrorText id="name-error" errors={errors.name} /></div>
          <div className="field"><label htmlFor="config-key">Machine key</label><input id="config-key" value={key} maxLength={64} readOnly={editing} aria-invalid={Boolean(errors.key)} aria-describedby={described("key", "key-hint")} onChange={(event) => { setKeyEdited(true); setKey(event.target.value); }} /><p className="field-hint" id="key-hint">{editing ? "Keys are immutable after creation." : "Generated from the name; editable before creation."}</p><ErrorText id="key-error" errors={errors.key} /></div>
          <div className="field field-wide"><label htmlFor="config-description">Description</label><textarea id="config-description" value={description} maxLength={1000} rows={2} onChange={(event) => setDescription(event.target.value)} /></div>
          <div className="field"><label htmlFor="config-type">Value type</label><select id="config-type" value={type} disabled={editing} onChange={(event) => changeType(event.target.value as ConfigValueType)}>{TYPES.map((item) => <option key={item} value={item}>{item}</option>)}</select>{editing && <p className="field-hint">Type is immutable.</p>}</div>
          <div className="field"><label htmlFor="config-owner">Owner team</label><input id="config-owner" value={ownerTeam} maxLength={64} aria-invalid={Boolean(errors.ownerTeam)} aria-describedby={described("ownerTeam")} onChange={(event) => setOwnerTeam(event.target.value)} /><ErrorText id="ownerTeam-error" errors={errors.ownerTeam} /></div>
          <ValueField id="value" label="Configured value" type={type} value={value} setValue={setValue} errors={errors.value} />
          <ValueField id="offValue" label="Off value" type={type} value={offValue} setValue={setOffValue} errors={errors.offValue} />
          <div className="field field-wide"><label htmlFor="config-tags">Tags</label><input id="config-tags" value={tags} aria-invalid={Boolean(errors.tags)} aria-describedby={described("tags", "tags-hint")} onChange={(event) => setTags(event.target.value)} /><p className="field-hint" id="tags-hint">Separate tags with commas.</p><ErrorText id="tags-error" errors={errors.tags} /></div>
          <label className="check-field"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /><span><strong>Enabled</strong><small>Evaluation uses the configured value while enabled.</small></span></label>
          {editing && <div className="field"><label htmlFor="config-status">Lifecycle status</label><select id="config-status" value={status} onChange={(event) => setStatus(event.target.value as "active" | "archived")}><option value="active">Active</option><option value="archived">Archived</option></select></div>}
        </div>
        {production && <div className="production-confirm"><label><input type="checkbox" checked={productionConfirmed} aria-invalid={Boolean(errors.productionConfirmation)} aria-describedby={errors.productionConfirmation ? "productionConfirmation-error" : undefined} onChange={(event) => setProductionConfirmed(event.target.checked)} /><span><strong>Confirm production change</strong><small>I understand this mutation affects the production environment.</small></span></label><ErrorText id="productionConfirmation-error" errors={errors.productionConfirmation} /></div>}
      </div>
      <footer className="dialog-footer"><button className="secondary-button" type="button" disabled={saving} onClick={() => dialogRef.current?.close()}>Cancel</button><button className="primary-button" type="submit" disabled={saving}>{saving ? "Saving…" : editing ? "Save changes" : "Create config"}</button></footer>
    </form>
  </dialog>;
}

function ValueField({ id, label, type, value, setValue, errors }: { id: "value" | "offValue"; label: string; type: ConfigValueType; value: string; setValue: (value: string) => void; errors?: string[] }) {
  const errorId = `${id}-error`;
  return <div className="field field-wide"><label htmlFor={`config-${id}`}>{label}</label>
    {type === "boolean" ? <select id={`config-${id}`} value={value} aria-invalid={Boolean(errors)} aria-describedby={errors?.length ? errorId : undefined} onChange={(event) => setValue(event.target.value)}><option value="true">true</option><option value="false">false</option></select> :
      type === "json" ? <textarea className="code-editor" id={`config-${id}`} value={value} rows={5} spellCheck={false} aria-invalid={Boolean(errors)} aria-describedby={errors?.length ? errorId : undefined} onChange={(event) => setValue(event.target.value)} /> :
        <input id={`config-${id}`} value={value} inputMode={type === "string" ? "text" : "decimal"} aria-invalid={Boolean(errors)} aria-describedby={errors?.length ? errorId : undefined} onChange={(event) => setValue(event.target.value)} />}
    <ErrorText id={errorId} errors={errors} />
  </div>;
}
