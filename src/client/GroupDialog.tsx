import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, requestApi } from "./api";

interface ConfigGroup {
  id: string;
  serviceId: string;
  key: string;
  name: string;
  description: string;
  createdAt: string;
}

interface Props {
  serviceId: string;
  production: boolean;
  onClose: () => void;
  onCreated: (group: ConfigGroup) => void;
}

type Fields = Record<string, string[]>;
const KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function slugify(value: string): string {
  return value.toLocaleLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 64);
}

function ErrorText({ id, errors }: { id: string; errors?: string[] }) {
  return errors?.length ? <p className="field-error" id={id}>{errors.join(" ")}</p> : null;
}

export function GroupDialog({ serviceId, production, onClose, onCreated }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [keyEdited, setKeyEdited] = useState(false);
  const [description, setDescription] = useState("");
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

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextErrors: Fields = {};
    if (!name.trim()) nextErrors.name = ["Name is required."];
    if (!KEY_PATTERN.test(key)) nextErrors.key = ["Use lowercase letters, numbers, and single hyphens."];
    if (production && !productionConfirmed) nextErrors.productionConfirmation = ["Confirm the production change before saving."];
    setErrors(nextErrors);
    setGeneralError(null);
    if (Object.keys(nextErrors).length > 0) {
      requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus());
      return;
    }

    setSaving(true);
    try {
      const headers = productionConfirmed ? { "X-Confirm-Production": "true" } : undefined;
      const created = await requestApi<ConfigGroup>(`/api/services/${encodeURIComponent(serviceId)}/config-groups`, {
        method: "POST",
        headers,
        body: JSON.stringify({ key, name: name.trim(), description: description.trim() }),
      });
      onCreated(created);
    } catch (error) {
      if (error instanceof ApiError) {
        setErrors(error.fieldErrors);
        setGeneralError(error.status === 409 ? "A config group with this key already exists in the service." : error.message);
        requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus());
      } else {
        setGeneralError("An unexpected error occurred while creating the group.");
      }
      setSaving(false);
    }
  }

  const described = (field: string, hint?: string) => [hint, errors[field]?.length ? `${field}-error` : null].filter(Boolean).join(" ") || undefined;
  return <dialog ref={dialogRef} className="config-dialog group-dialog" aria-labelledby="group-dialog-title" onClose={onClose} onCancel={(event) => { if (saving) event.preventDefault(); }}>
    <form onSubmit={(event) => void submit(event)}>
      <header className="dialog-header"><div><p className="eyebrow">New namespace</p><h2 id="group-dialog-title">Create config group</h2></div><button className="icon-button" type="button" aria-label="Close dialog" disabled={saving} onClick={() => dialogRef.current?.close()}>×</button></header>
      <div className="dialog-body">
        {generalError && <div className="dialog-error" role="alert"><strong>Couldn’t create config group</strong><p>{generalError}</p></div>}
        <div className="form-grid">
          <div className="field"><label htmlFor="group-name">Display name</label><input autoFocus id="group-name" value={name} maxLength={100} aria-invalid={Boolean(errors.name)} aria-describedby={described("name")} onChange={(event) => { setName(event.target.value); if (!keyEdited) setKey(slugify(event.target.value)); }} /><ErrorText id="name-error" errors={errors.name} /></div>
          <div className="field"><label htmlFor="group-key">Machine key</label><input id="group-key" value={key} maxLength={64} aria-invalid={Boolean(errors.key)} aria-describedby={described("key", "group-key-hint")} onChange={(event) => { setKeyEdited(true); setKey(event.target.value); }} /><p className="field-hint" id="group-key-hint">Generated from the name; editable before creation.</p><ErrorText id="key-error" errors={errors.key} /></div>
          <div className="field field-wide"><label htmlFor="group-description">Description</label><textarea id="group-description" value={description} maxLength={1000} rows={3} onChange={(event) => setDescription(event.target.value)} /></div>
        </div>
        {production && <div className="production-confirm"><label><input type="checkbox" checked={productionConfirmed} aria-invalid={Boolean(errors.productionConfirmation)} aria-describedby={errors.productionConfirmation ? "productionConfirmation-error" : undefined} onChange={(event) => setProductionConfirmed(event.target.checked)} /><span><strong>Confirm production change</strong><small>I understand this creates a new namespace in the production environment.</small></span></label><ErrorText id="productionConfirmation-error" errors={errors.productionConfirmation} /></div>}
      </div>
      <footer className="dialog-footer"><button className="secondary-button" type="button" disabled={saving} onClick={() => dialogRef.current?.close()}>Cancel</button><button className="primary-button" type="submit" disabled={saving}>{saving ? "Creating…" : "Create group"}</button></footer>
    </form>
  </dialog>;
}
