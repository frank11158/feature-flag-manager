import { useEffect, useMemo, useState } from "react";
import type { ConfigValue, ConfigValueType } from "../domain/config";
import type { EvaluationReason } from "../domain/evaluation";
import { useApiCollection, type LoadStatus } from "./api";
import { ConfigDialog } from "./ConfigDialog";
import { DetailDialog } from "./DetailDialog";
import { GroupDialog } from "./GroupDialog";
import type { ConfigSummary } from "./types";

interface Environment { id: string; key: string; name: string; kind: "development" | "staging" | "production" | "custom" }
interface Service { id: string; key: string; name: string; description: string; ownerTeam: string }
interface ConfigGroup { id: string; key: string; name: string; description: string }
type EnabledFilter = "all" | "enabled" | "disabled";
type TypeFilter = "all" | ConfigValueType;

const TYPE_OPTIONS: { value: TypeFilter; label: string }[] = [
  { value: "all", label: "All types" }, { value: "boolean", label: "Boolean" },
  { value: "string", label: "String" }, { value: "integer", label: "Integer" },
  { value: "number", label: "Number" }, { value: "json", label: "JSON" },
];

function useSelectedId<T extends { id: string }>(items: T[], status: LoadStatus) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  useEffect(() => {
    if (status === "success") setSelectedId((current) => items.some(({ id }) => id === current) ? current : items[0]?.id ?? null);
  }, [items, status]);
  return [selectedId, setSelectedId] as const;
}

function displayValue(value: ConfigValue | null, reason: EvaluationReason): string {
  if (value === null) return ["CONFIG_NOT_FOUND", "TYPE_MISMATCH", "EVALUATION_ERROR"].includes(reason) ? "Unavailable" : "null";
  if (typeof value === "string") return value === "" ? '""' : value;
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function sourceLabel(reason: EvaluationReason): string {
  return ({ CLUSTER_OVERRIDE: "Cluster override", REGION_OVERRIDE: "Region override", ENVIRONMENT_CONFIG: "Environment config",
    DISABLED: "Off value", CONFIG_NOT_FOUND: "Not found", TYPE_MISMATCH: "Safe fallback", EVALUATION_ERROR: "Evaluation error" })[reason];
}

function formattedDate(source: string): string {
  const date = new Date(source);
  return Number.isNaN(date.getTime()) ? "Unknown" : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function LoadingState({ label }: { label: string }) {
  return <p className="state-message" role="status"><span className="spinner" aria-hidden="true" />{label}</p>;
}

function ErrorState({ message, retry }: { message: string; retry: () => void }) {
  return <div className="state-message error-state" role="alert"><div><strong>We couldn’t load this view.</strong><p>{message}</p></div><button className="secondary-button" type="button" onClick={retry}>Try again</button></div>;
}

export function App() {
  const environments = useApiCollection<Environment>("/api/environments", "environments");
  const [environmentId, setEnvironmentId] = useSelectedId(environments.data, environments.status);
  const environment = environments.data.find(({ id }) => id === environmentId) ?? null;
  const services = useApiCollection<Service>(environmentId ? `/api/environments/${encodeURIComponent(environmentId)}/services` : null, "services");
  const [serviceId, setServiceId] = useSelectedId(services.data, services.status);
  const service = services.data.find(({ id }) => id === serviceId) ?? null;
  const groups = useApiCollection<ConfigGroup>(serviceId ? `/api/services/${encodeURIComponent(serviceId)}/config-groups` : null, "configGroups");
  const [groupId, setGroupId] = useSelectedId(groups.data, groups.status);
  const group = groups.data.find(({ id }) => id === groupId) ?? null;
  const configs = useApiCollection<ConfigSummary>(groupId ? `/api/config-groups/${encodeURIComponent(groupId)}/configs` : null, "configs");
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [enabledFilter, setEnabledFilter] = useState<EnabledFilter>("all");
  const [dialogConfig, setDialogConfig] = useState<ConfigSummary | "create" | null>(null);
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => { setSearch(""); setTypeFilter("all"); setEnabledFilter("all"); }, [groupId]);
  const filteredConfigs = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase();
    return configs.data.filter((config) => {
      if (typeFilter !== "all" && config.valueType !== typeFilter) return false;
      if (enabledFilter !== "all" && config.enabled !== (enabledFilter === "enabled")) return false;
      return !needle || [config.key, config.name, config.description, config.ownerTeam, ...config.tags].some((value) => value.toLocaleLowerCase().includes(needle));
    });
  }, [configs.data, enabledFilter, search, typeFilter]);

  return <div className="app-shell">
    <header className="topbar">
      <a className="brand" href="#main-content" aria-label="Skip to main content"><span className="brand-mark" aria-hidden="true">F</span><span><strong>Feature Flag</strong><small>Manager</small></span></a>
      <div className="environment-control"><label htmlFor="environment">Environment</label>
        {environments.status === "error" ? <button className="compact-retry" type="button" onClick={environments.retry}>Retry environments</button> :
          <select id="environment" value={environmentId ?? ""} disabled={environments.status !== "success" || environments.data.length === 0} onChange={(event) => { setEnvironmentId(event.target.value); setServiceId(null); setGroupId(null); }}>
            {environments.status === "loading" && <option value="">Loading environments…</option>}
            {environments.status === "success" && environments.data.length === 0 && <option value="">No environments</option>}
            {environments.data.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>}
      </div>
    </header>

    {environment?.kind === "production" && <div className="production-warning" role="status"><span className="warning-icon" aria-hidden="true">!</span><div><strong>Production environment</strong><span>Changes here can affect live customers. Review values and scope carefully.</span></div></div>}

    <div className="workspace">
      <aside className="service-panel" aria-labelledby="services-heading">
        <div className="panel-heading"><p className="eyebrow">Configuration</p><h2 id="services-heading">Services</h2></div>
        {services.status === "loading" && <LoadingState label="Loading services…" />}
        {services.status === "error" && <ErrorState message={services.error ?? "Unknown error"} retry={services.retry} />}
        {services.status === "success" && services.data.length === 0 && <p className="empty-compact">No services in this environment.</p>}
        {services.data.length > 0 && <nav aria-label="Services"><ul className="service-list">{services.data.map((item) => <li key={item.id}><button type="button" className={item.id === serviceId ? "service-button selected" : "service-button"} aria-current={item.id === serviceId ? "page" : undefined} onClick={() => { if (item.id !== serviceId) { setServiceId(item.id); setGroupId(null); } }}><span className="service-avatar" aria-hidden="true">{item.name.slice(0, 1)}</span><span><strong>{item.name}</strong><small>{item.ownerTeam}</small></span></button></li>)}</ul></nav>}
      </aside>

      <main id="main-content" className="content" tabIndex={-1}>
        <nav className="breadcrumbs" aria-label="Breadcrumb"><ol><li>{environment?.name ?? "Environment"}</li><li>{service?.name ?? "Service"}</li><li aria-current="page">{group?.name ?? "Config group"}</li></ol></nav>
        {environments.status === "loading" && <LoadingState label="Loading environments…" />}
        {environments.status === "error" && <ErrorState message={environments.error ?? "Unknown error"} retry={environments.retry} />}
        {environments.status === "success" && environments.data.length === 0 && <section className="empty-state"><h1>No environments yet</h1><p>Add an environment before browsing configuration.</p></section>}
        {(services.status === "loading" || groups.status === "loading") && <LoadingState label="Loading configuration hierarchy…" />}
        {services.status === "success" && services.data.length === 0 && <section className="empty-state"><h1>No services yet</h1><p>This environment does not contain any services.</p></section>}
        {groups.status === "error" && <ErrorState message={groups.error ?? "Unknown error"} retry={groups.retry} />}
        {groups.status === "success" && groups.data.length === 0 && service && <section className="empty-state"><h1>No config groups yet</h1><p>Create a namespace for related feature flags and typed configuration.</p><button className="primary-button empty-action" type="button" onClick={() => setGroupDialogOpen(true)}>Create config group</button></section>}

        {groups.data.length > 0 && group && <>
          <section className="page-heading" aria-labelledby="configs-heading"><div><p className="eyebrow">{service?.key}</p><h1 id="configs-heading">{group.name}</h1><p>{group.description || "Typed configuration values for this service."}</p></div><div className="heading-actions"><span className="count-pill" aria-live="polite">{filteredConfigs.length} {filteredConfigs.length === 1 ? "config" : "configs"}</span><button className="primary-button" type="button" onClick={() => setDialogConfig("create")}>Create config</button></div></section>
          <div className="group-bar"><nav className="group-tabs" aria-label="Config groups">{groups.data.map((item) => <button key={item.id} type="button" aria-current={item.id === groupId ? "page" : undefined} className={item.id === groupId ? "active" : ""} onClick={() => setGroupId(item.id)}>{item.name}</button>)}</nav><button className="group-add-button" type="button" onClick={() => setGroupDialogOpen(true)}><span aria-hidden="true">＋</span> New group</button></div>
          <section className="config-card" aria-label="Configuration entries">
            <form className="filters" role="search" onSubmit={(event) => event.preventDefault()}>
              <div className="search-field"><label htmlFor="config-search">Search configs</label><span aria-hidden="true">⌕</span><input id="config-search" type="search" placeholder="Key, description, owner, or tag" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
              <div className="filter-field"><label htmlFor="type-filter">Type</label><select id="type-filter" value={typeFilter} onChange={(event) => setTypeFilter(event.target.value as TypeFilter)}>{TYPE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></div>
              <div className="filter-field"><label htmlFor="enabled-filter">Status</label><select id="enabled-filter" value={enabledFilter} onChange={(event) => setEnabledFilter(event.target.value as EnabledFilter)}><option value="all">All statuses</option><option value="enabled">Enabled</option><option value="disabled">Disabled</option></select></div>
            </form>
            {configs.status === "loading" && <LoadingState label="Loading configs…" />}
            {configs.status === "error" && <ErrorState message={configs.error ?? "Unknown error"} retry={configs.retry} />}
            {configs.status === "success" && configs.data.length === 0 && <div className="empty-state"><h2>No configs yet</h2><p>This group is ready for its first configuration entry.</p></div>}
            {configs.status === "success" && configs.data.length > 0 && filteredConfigs.length === 0 && <div className="empty-state"><h2>No matching configs</h2><p>Try a different search term or clear one of the filters.</p></div>}
            {filteredConfigs.length > 0 && <div className="table-scroll"><table><caption className="sr-only">Configurations in {group.name}</caption><thead><tr><th scope="col">Config</th><th scope="col">Type</th><th scope="col">Status</th><th scope="col">Effective value</th><th scope="col">Source</th><th scope="col">Owner</th><th scope="col">Version</th><th scope="col">Updated</th><th scope="col">Actions</th></tr></thead><tbody>{filteredConfigs.map((config) => <tr key={config.id}>
              <th scope="row"><button className="config-link" type="button" onClick={() => setDetailId(config.id)}><span className="config-key">{config.key}</span><span className="config-description">{config.description || config.name}</span></button></th>
              <td data-label="Type"><span className={`type-badge type-${config.valueType}`}>{config.valueType}</span></td>
              <td data-label="Status"><span className={config.enabled ? "status enabled" : "status disabled"}><span aria-hidden="true" />{config.enabled ? "Enabled" : "Disabled"}</span></td>
              <td data-label="Effective value"><code title={displayValue(config.effective.value, config.effective.reason)}>{displayValue(config.effective.value, config.effective.reason)}</code></td>
              <td data-label="Source"><span className="source-label">{sourceLabel(config.effective.reason)}</span></td><td data-label="Owner">{config.ownerTeam}</td><td data-label="Version"><span className="version">v{config.version}</span></td><td data-label="Updated"><time dateTime={config.updatedAt}>{formattedDate(config.updatedAt)}</time></td><td data-label="Actions"><button className="text-button" type="button" onClick={() => setDialogConfig(config)}>Edit</button></td>
            </tr>)}</tbody></table></div>}
          </section>
        </>}
      </main>
    </div>
    <p className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</p>
    {detailId && <DetailDialog configId={detailId} production={environment?.kind === "production"} onClose={() => setDetailId(null)} onEdit={(config) => { setDetailId(null); setDialogConfig(config); }} onChanged={(message) => { setAnnouncement(""); configs.retry(); requestAnimationFrame(() => setAnnouncement(message)); }} />}
    {groupDialogOpen && serviceId && <GroupDialog serviceId={serviceId} production={environment?.kind === "production"} onClose={() => setGroupDialogOpen(false)} onCreated={(created) => { setGroupDialogOpen(false); setGroupId(created.id); setAnnouncement(""); groups.retry(); requestAnimationFrame(() => { setAnnouncement(`${created.name} was created.`); document.getElementById("main-content")?.focus(); }); }} />}
    {dialogConfig && groupId && <ConfigDialog key={dialogConfig === "create" ? `create-${groupId}` : `${dialogConfig.id}-${dialogConfig.version}`} config={dialogConfig === "create" ? undefined : dialogConfig} groupId={groupId} production={environment?.kind === "production"} onClose={() => setDialogConfig(null)} onSaved={(message) => { setDialogConfig(null); setAnnouncement(""); configs.retry(); requestAnimationFrame(() => { setAnnouncement(message); document.getElementById("main-content")?.focus(); }); }} />}
  </div>;
}
