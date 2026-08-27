import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ConfigValue, ConfigValueType } from "../domain/config";
import type { EvaluationDetails } from "../domain/evaluation";
import { requestApi } from "./api";
import type { ConfigSummary } from "./types";
import { editorValue, parseTypedValue } from "./value-input";

interface OverrideRecord { id: string; scopeType: "region" | "cluster"; scopeKey: string; enabled: boolean; value: ConfigValue; version: number }
interface ConfigDetails extends ConfigSummary { path: string; overrides: OverrideRecord[] }
interface Revision { id: string; revision: number; action: string; actor: string; requestId: string; scope: unknown; before: unknown; after: unknown; createdAt: string }
interface Props { configId: string; production: boolean; onClose: () => void; onEdit: (config: ConfigSummary) => void; onChanged: (message: string) => void }
const KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function showValue(value: unknown): string {
  if (typeof value === "string") return value === "" ? '""' : value;
  const serialized = JSON.stringify(value, null, 2);
  return serialized ?? String(value);
}
function defaultValue(type: ConfigValueType): string { return type === "boolean" ? "true" : type === "json" ? "{}" : type === "string" ? "" : "0"; }
function when(source: string): string { const date = new Date(source); return Number.isNaN(date.getTime()) ? "Unknown time" : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date); }
function summary(value: unknown): string { if (value == null) return "None"; const text = JSON.stringify(value); return text.length > 180 ? `${text.slice(0, 177)}…` : text; }
function reasonText(reason: EvaluationDetails["reason"]): string {
  return ({ CLUSTER_OVERRIDE: "A matching cluster override supplied the value.", REGION_OVERRIDE: "A matching region override supplied the value.", ENVIRONMENT_CONFIG: "No matching deployment override was present, so the environment value was used.", DISABLED: "The selected scope is disabled, so the off value was returned.", CONFIG_NOT_FOUND: "The config was not found.", TYPE_MISMATCH: "Stored data was invalid, so evaluation returned the safe fallback.", EVALUATION_ERROR: "Evaluation could not safely resolve a value." })[reason];
}

export function DetailDialog({ configId, production, onClose, onEdit, onChanged }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const [details, setDetails] = useState<ConfigDetails | null>(null);
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [editingOverride, setEditingOverride] = useState<OverrideRecord | null>(null);
  const [scopeType, setScopeType] = useState<"region" | "cluster">("region");
  const [scopeKey, setScopeKey] = useState("");
  const [overrideEnabled, setOverrideEnabled] = useState(true);
  const [overrideValue, setOverrideValue] = useState("");
  const [productionConfirmed, setProductionConfirmed] = useState(false);
  const [mutationBusy, setMutationBusy] = useState(false);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [revertError, setRevertError] = useState<string | null>(null);
  const [overrideErrors, setOverrideErrors] = useState<{ scopeKey?: string; value?: string; production?: string }>({});
  const [region, setRegion] = useState("");
  const [cluster, setCluster] = useState("");
  const [evaluation, setEvaluation] = useState<EvaluationDetails | null>(null);
  const [evaluationError, setEvaluationError] = useState<string | null>(null);
  const [previewErrors, setPreviewErrors] = useState<{ region?: string; cluster?: string }>({});
  const [evaluating, setEvaluating] = useState(false);

  useEffect(() => {
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialogRef.current && !dialogRef.current.open) dialogRef.current.showModal();
    return () => returnFocusRef.current?.focus();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setLoadError(null);
    void Promise.all([
      requestApi<ConfigDetails>(`/api/configs/${encodeURIComponent(configId)}`, { signal: controller.signal }),
      requestApi<{ revisions: Revision[] }>(`/api/configs/${encodeURIComponent(configId)}/revisions?limit=50`, { signal: controller.signal }),
    ]).then(([config, history]) => {
      if (controller.signal.aborted) return;
      setDetails(config); setRevisions(history.revisions); setLoading(false);
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setLoadError(error instanceof Error ? error.message : "Could not load config details."); setLoading(false);
    });
    return () => controller.abort();
  }, [configId, reload]);

  function openOverride(record?: OverrideRecord) {
    if (!details) return;
    setEditingOverride(record ?? null); setScopeType(record?.scopeType ?? "region"); setScopeKey(record?.scopeKey ?? "");
    setOverrideEnabled(record?.enabled ?? true); setOverrideValue(record ? editorValue(record.value, details.valueType) : defaultValue(details.valueType));
    setMutationError(null); setOverrideErrors({}); setProductionConfirmed(false); setOverrideOpen(true);
  }

  function refreshed(message: string) {
    setOverrideOpen(false); setEditingOverride(null); setProductionConfirmed(false); setReload((value) => value + 1); onChanged(message);
  }

  async function saveOverride(event: FormEvent) {
    event.preventDefault(); if (!details) return;
    setMutationError(null);
    const nextErrors: { scopeKey?: string; value?: string; production?: string } = {};
    if (!KEY_PATTERN.test(scopeKey)) nextErrors.scopeKey = "Use lowercase letters, numbers, and single hyphens.";
    const parsed = parseTypedValue(details.valueType, overrideValue);
    if (parsed.error) nextErrors.value = parsed.error;
    if (production && !productionConfirmed) nextErrors.production = "Confirm the production change before saving the override.";
    setOverrideErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus());
      return;
    }
    setMutationBusy(true);
    try {
      await requestApi(`/api/configs/${encodeURIComponent(configId)}/overrides`, { method: "PUT", headers: productionConfirmed ? { "X-Confirm-Production": "true" } : undefined, body: JSON.stringify({ scopeType, scopeKey, enabled: overrideEnabled, value: parsed.value, expectedConfigVersion: details.version, expectedOverrideVersion: editingOverride?.version ?? null }) });
      refreshed(`${scopeType} override ${scopeKey} was ${editingOverride ? "updated" : "created"}.`);
    } catch (error) { setMutationError(error instanceof Error ? error.message : "Could not save override."); }
    finally { setMutationBusy(false); }
  }

  async function removeOverride(record: OverrideRecord) {
    if (!details) return;
    setMutationError(null);
    if (production && !productionConfirmed) {
      setOverrideErrors({ production: "Confirm the production change before deleting an override." });
      requestAnimationFrame(() => document.getElementById("detail-production-confirm")?.focus());
      return;
    }
    if (!window.confirm(`Delete the ${record.scopeType} override for ${record.scopeKey}?`)) return;
    setMutationBusy(true);
    const query = new URLSearchParams({ expectedConfigVersion: String(details.version), expectedOverrideVersion: String(record.version) });
    try {
      await requestApi(`/api/configs/${encodeURIComponent(configId)}/overrides/${encodeURIComponent(record.id)}?${query}`, { method: "DELETE", headers: productionConfirmed ? { "X-Confirm-Production": "true" } : undefined });
      refreshed(`${record.scopeType} override ${record.scopeKey} was deleted.`);
    } catch (error) { setMutationError(error instanceof Error ? error.message : "Could not delete override."); }
    finally { setMutationBusy(false); }
  }

  async function preview(event: FormEvent) {
    event.preventDefault(); setEvaluationError(null); setEvaluation(null);
    const nextErrors: { region?: string; cluster?: string } = {};
    if (region && !KEY_PATTERN.test(region)) nextErrors.region = "Use lowercase letters, numbers, and single hyphens.";
    if (cluster && !KEY_PATTERN.test(cluster)) nextErrors.cluster = "Use lowercase letters, numbers, and single hyphens.";
    setPreviewErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus());
      return;
    }
    setEvaluating(true);
    try { setEvaluation(await requestApi<EvaluationDetails>("/api/evaluations", { method: "POST", body: JSON.stringify({ configId, ...(region ? { region } : {}), ...(cluster ? { cluster } : {}) }) })); }
    catch (error) { setEvaluationError(error instanceof Error ? error.message : "Evaluation failed."); }
    finally { setEvaluating(false); }
  }

  async function revertTo(revision: Revision) {
    if (!details) return;
    setRevertError(null);
    const warning = production
      ? `Revert the production config to revision ${revision.revision}? Deployment overrides will remain unchanged.`
      : `Revert this config to revision ${revision.revision}? Deployment overrides will remain unchanged.`;
    if (!window.confirm(warning)) return;
    setMutationBusy(true);
    try {
      await requestApi(`/api/configs/${encodeURIComponent(configId)}/revert`, {
        method: "POST",
        headers: production ? { "X-Confirm-Production": "true" } : undefined,
        body: JSON.stringify({ targetRevision: revision.revision, expectedVersion: details.version }),
      });
      refreshed(`Config was restored from revision ${revision.revision} as a new version.`);
    } catch (error) {
      setRevertError(error instanceof Error ? error.message : "Could not revert the config.");
    } finally {
      setMutationBusy(false);
    }
  }

  return <dialog ref={dialogRef} className="config-dialog detail-dialog" aria-labelledby="detail-title" onClose={onClose} onCancel={(event) => { if (mutationBusy) event.preventDefault(); }}>
    <div className="dialog-header"><div><p className="eyebrow">Config details</p><h2 id="detail-title">{details?.name ?? "Loading config…"}</h2></div><div className="detail-header-actions">{details && <button className="secondary-button" type="button" onClick={() => onEdit(details)}>Edit config</button>}<button className="icon-button" type="button" aria-label="Close details" disabled={mutationBusy} onClick={() => dialogRef.current?.close()}>×</button></div></div>
    <div className="dialog-body detail-body">
      {loading && <p className="state-message" role="status"><span className="spinner" aria-hidden="true" />Loading config details…</p>}
      {loadError && <div className="dialog-error" role="alert"><strong>Couldn’t load details</strong><p>{loadError}</p><button className="secondary-button" type="button" onClick={() => setReload((value) => value + 1)}>Try again</button></div>}
      {details && !loading && <>
        <section aria-labelledby="overview-heading"><div className="section-heading"><h3 id="overview-heading">Overview</h3><span className={details.enabled ? "status enabled" : "status disabled"}><span aria-hidden="true" />{details.enabled ? "Enabled" : "Disabled"}</span></div>
          <dl className="detail-grid"><div className="detail-wide"><dt>Full path</dt><dd><code>{details.path}</code></dd></div><div><dt>Type</dt><dd>{details.valueType}</dd></div><div><dt>Version</dt><dd>v{details.version}</dd></div><div><dt>Owner</dt><dd>{details.ownerTeam}</dd></div><div><dt>Tags</dt><dd>{details.tags.length ? details.tags.join(", ") : "None"}</dd></div><div className="detail-wide"><dt>Description</dt><dd>{details.description || "No description"}</dd></div><div><dt>Configured value</dt><dd><pre>{showValue(details.value)}</pre></dd></div><div><dt>Off value</dt><dd><pre>{showValue(details.offValue)}</pre></dd></div></dl>
        </section>

        <section aria-labelledby="overrides-heading"><div className="section-heading"><div><h3 id="overrides-heading">Deployment overrides</h3><p>Cluster overrides take precedence over region overrides, then the environment value.</p></div><button className="secondary-button" type="button" onClick={() => openOverride()}>Add override</button></div>
          {mutationError && <div className="inline-error" role="alert">{mutationError}</div>}
          {production && <><label className="production-confirm compact"><input id="detail-production-confirm" type="checkbox" checked={productionConfirmed} aria-invalid={Boolean(overrideErrors.production)} aria-describedby={overrideErrors.production ? "detail-production-error" : undefined} onChange={(event) => { setProductionConfirmed(event.target.checked); setOverrideErrors((current) => ({ ...current, production: undefined })); }} /><span><strong>Confirm production override change</strong><small>Required before saving or deleting an override.</small></span></label>{overrideErrors.production && <p className="field-error" id="detail-production-error" role="alert">{overrideErrors.production}</p>}</>}
          {details.overrides.length === 0 ? <p className="detail-empty">No overrides. Evaluation inherits the environment config.</p> : <ul className="override-list">{details.overrides.map((record) => <li key={record.id}><div><span className="scope-badge">{record.scopeType}</span><strong>{record.scopeKey}</strong><small>{record.enabled ? showValue(record.value) : `Disabled → ${showValue(details.offValue)}`} · v{record.version}</small></div><div><button type="button" className="text-button" disabled={mutationBusy} onClick={() => openOverride(record)}>Edit</button><button type="button" className="text-button danger" disabled={mutationBusy} onClick={() => void removeOverride(record)}>Delete</button></div></li>)}</ul>}
          {overrideOpen && <form className="override-form" onSubmit={(event) => void saveOverride(event)}><h4>{editingOverride ? "Update override" : "Add override"}</h4><div className="form-grid"><div className="field"><label htmlFor="override-scope">Deployment scope</label><select id="override-scope" value={scopeType} disabled={Boolean(editingOverride)} onChange={(event) => setScopeType(event.target.value as "region" | "cluster")}><option value="region">Region</option><option value="cluster">Cluster</option></select></div><div className="field"><label htmlFor="override-key">{scopeType === "region" ? "Region key" : "Cluster key"}</label><input id="override-key" value={scopeKey} readOnly={Boolean(editingOverride)} placeholder={scopeType === "region" ? "south-central" : "south-central-a"} aria-invalid={Boolean(overrideErrors.scopeKey)} aria-describedby={overrideErrors.scopeKey ? "override-key-error" : undefined} onChange={(event) => setScopeKey(event.target.value)} />{overrideErrors.scopeKey && <p className="field-error" id="override-key-error" role="alert">{overrideErrors.scopeKey}</p>}</div><div className="field"><label htmlFor="override-state">State</label><select id="override-state" value={overrideEnabled ? "enabled" : "disabled"} onChange={(event) => setOverrideEnabled(event.target.value === "enabled")}><option value="enabled">Enabled</option><option value="disabled">Disabled</option></select></div><div className="field"><label htmlFor="override-value">Typed value ({details.valueType})</label>{details.valueType === "boolean" ? <select id="override-value" value={overrideValue} aria-invalid={Boolean(overrideErrors.value)} aria-describedby={overrideErrors.value ? "override-value-error" : undefined} onChange={(event) => setOverrideValue(event.target.value)}><option>true</option><option>false</option></select> : details.valueType === "json" ? <textarea id="override-value" className="code-editor" rows={4} value={overrideValue} aria-invalid={Boolean(overrideErrors.value)} aria-describedby={overrideErrors.value ? "override-value-error" : undefined} onChange={(event) => setOverrideValue(event.target.value)} /> : <input id="override-value" value={overrideValue} aria-invalid={Boolean(overrideErrors.value)} aria-describedby={overrideErrors.value ? "override-value-error" : undefined} onChange={(event) => setOverrideValue(event.target.value)} />}{overrideErrors.value && <p className="field-error" id="override-value-error" role="alert">{overrideErrors.value}</p>}</div></div><div className="form-actions"><button type="button" className="secondary-button" onClick={() => setOverrideOpen(false)}>Cancel</button><button type="submit" className="primary-button" disabled={mutationBusy}>{mutationBusy ? "Saving…" : "Save override"}</button></div></form>}
        </section>

        <section aria-labelledby="preview-heading"><div className="section-heading"><div><h3 id="preview-heading">Evaluation preview</h3><p>Enter the deployment location to explain the effective result.</p></div></div><form className="preview-form" onSubmit={(event) => void preview(event)}><div className="field"><label htmlFor="preview-region">Region key <span>(optional)</span></label><input id="preview-region" value={region} placeholder="south-central" aria-invalid={Boolean(previewErrors.region)} aria-describedby={previewErrors.region ? "preview-region-error" : undefined} onChange={(event) => setRegion(event.target.value)} />{previewErrors.region && <p className="field-error" id="preview-region-error" role="alert">{previewErrors.region}</p>}</div><div className="field"><label htmlFor="preview-cluster">Cluster key <span>(optional)</span></label><input id="preview-cluster" value={cluster} placeholder="south-central-a" aria-invalid={Boolean(previewErrors.cluster)} aria-describedby={previewErrors.cluster ? "preview-cluster-error" : undefined} onChange={(event) => setCluster(event.target.value)} />{previewErrors.cluster && <p className="field-error" id="preview-cluster-error" role="alert">{previewErrors.cluster}</p>}</div><button className="primary-button" type="submit" disabled={evaluating}>{evaluating ? "Evaluating…" : "Evaluate"}</button></form>
          {evaluationError && <div className="inline-error" role="alert">{evaluationError}</div>}{evaluation && <div className="evaluation-result" aria-live="polite"><div><span>Effective value</span><strong><code>{showValue(evaluation.value)}</code></strong></div><div><span>State</span><strong>{evaluation.enabled ? "Enabled" : "Disabled"}</strong></div><div><span>Reason</span><strong>{evaluation.reason}</strong></div><div><span>Revision</span><strong>{evaluation.revision == null ? "—" : `v${evaluation.revision}`}</strong></div><p>{reasonText(evaluation.reason)} Matched scope: {evaluation.matchedScope ? Object.entries(evaluation.matchedScope).map(([key, value]) => `${key}=${value}`).join(", ") : "none"}.</p></div>}
        </section>

        <section aria-labelledby="history-heading"><div className="section-heading"><div><h3 id="history-heading">Revision history</h3><p>Append-only management events, newest first. Reverting restores base config fields while keeping current deployment overrides.</p></div></div>{revertError && <div className="inline-error" role="alert">{revertError}</div>}{revisions.length === 0 ? <p className="detail-empty">No revisions recorded.</p> : <ol className="timeline">{revisions.map((revision) => <li key={revision.id}><span className="timeline-dot" aria-hidden="true" /><div className="timeline-card"><div><strong>{revision.action.replaceAll("_", " ")}</strong><span>v{revision.revision}</span>{revision.revision < details.version && <button className="text-button" type="button" disabled={mutationBusy} onClick={() => void revertTo(revision)}>Revert to this version</button>}</div><p>{revision.actor} · <time dateTime={revision.createdAt}>{when(revision.createdAt)}</time></p><dl><div><dt>Request ID</dt><dd><code>{revision.requestId}</code></dd></div><div><dt>Scope</dt><dd>{summary(revision.scope)}</dd></div><div><dt>Before</dt><dd title={summary(revision.before)}>{summary(revision.before)}</dd></div><div><dt>After</dt><dd title={summary(revision.after)}>{summary(revision.after)}</dd></div></dl></div></li>)}</ol>}</section>
      </>}
    </div>
  </dialog>;
}
