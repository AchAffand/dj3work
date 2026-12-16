import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { Project, ProjectSummary } from "../../domain/projects/types";
import { AppPageState } from "../../app/AppPageState";
import { formatDate } from "../../app/format";
import { useAppServices } from "../../app/AppServices";
import { useToast } from "../../app/ToastProvider";
import { parseFormulaOptionMaterialKey } from "../recap/materialSelection";


type ProjectGroup = { root: ProjectSummary; revisions: ProjectSummary[] };

function estimateProjectTotal(project: Project): number {
  let total = 0;
  for (const line of project.lines) {
    for (const material of line.resultSnapshot.items) {
      const candidates = project.prices.filter((price) => price.materialCode === material.materialCode);
      const exact = line.priceCatalogId && line.priceVariantId
        ? candidates.find((price) => price.catalogId === line.priceCatalogId && price.variantId === line.priceVariantId)
        : undefined;
      const price = exact ?? candidates.find((candidate) => candidate.unitPrice !== null) ?? candidates[0];
      if (price?.unitPrice !== null && price?.unitPrice !== undefined) {
        total += material.quantity * line.count * price.unitPrice;
      }
    }
  }

  const extras = project.extraMaterials ?? [];
  for (const item of extras) {
    if (item.unitPrice === null) continue;
    if (item.modelLineId) {
      const line = project.lines.find((candidate) => candidate.id === item.modelLineId);
      if (line) total += item.quantity * line.count * item.unitPrice;
      continue;
    }
    const option = parseFormulaOptionMaterialKey(item.name);
    if (option) {
      const line = project.lines[option.modelIndex - 1];
      total += item.quantity * (line?.count ?? 1) * item.unitPrice;
    } else {
      total += item.quantity * item.unitPrice;
    }
  }
  return total;
}


export function ProjectsPage() {
  const { repository } = useAppServices();
  const { notify } = useToast();
  const navigate = useNavigate();
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [pendingDelete, setPendingDelete] = useState<ProjectSummary | null>(null);
  const [deletingProjectId, setDeletingProjectId] = useState<string | null>(null);
  const [cloningProjectId, setCloningProjectId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [comparison, setComparison] = useState<{ original: Project; revision: Project } | null>(null);
  const [comparing, setComparing] = useState(false);

  const loadProjects = useCallback(async () => {
    if (!repository) return;
    setLoading(true);
    setError(null);
    try { setProjects(await repository.listProjects()); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Daftar proyek tidak dapat dibuka."); }
    finally { setLoading(false); }
  }, [repository]);

  async function cloneProject(project: ProjectSummary) {
    if (!repository) return;
    setCloningProjectId(project.id);
    setActionError(null);
    try {
      const newId = await repository.cloneProject(project.id);
      notify("success", `Salinan revisi dari “${project.name}” berhasil dibuat. Proyek asli tetap utuh.`);
      await loadProjects();
      navigate(`/calculator?project=${encodeURIComponent(newId)}`);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : "Proyek gagal diduplikasi.";
      setActionError(detail);
      notify("error", detail);
    } finally { setCloningProjectId(null); }
  }

  async function compareVersions(originalSummary: ProjectSummary, revisionSummary: ProjectSummary) {
    if (!repository) return;
    setComparing(true);
    setActionError(null);
    try {
      const [original, revision] = await Promise.all([
        repository.loadProject(originalSummary.id),
        repository.loadProject(revisionSummary.id),
      ]);
      if (!original || !revision) throw new Error("Salah satu versi proyek tidak dapat dibuka.");
      setComparison({ original, revision });
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : "Perbandingan proyek gagal dimuat.";
      setActionError(detail);
      notify("error", detail);
    } finally {
      setComparing(false);
    }
  }

  async function deleteProject(project: ProjectSummary) {
    if (!repository) return;
    setDeletingProjectId(project.id);
    setActionError(null);
    try {
      await repository.deleteProject(project.id);
      setProjects((current) => current.filter((item) => item.id !== project.id));
      setPendingDelete(null);
      notify("success", `Proyek “${project.name}” berhasil dihapus.`);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : "Proyek gagal dihapus.";
      setActionError(detail);
      notify("error", detail);
    } finally { setDeletingProjectId(null); }
  }

  useEffect(() => { void loadProjects(); }, [loadProjects]);

  const groups = useMemo<ProjectGroup[]>(() => {
    const byId = new Map(projects.map((project) => [project.id, project]));
    const grouped = new Map<string, ProjectSummary[]>();
    for (const project of projects) {
      const rootId = project.parentProjectId ?? project.id;
      const members = grouped.get(rootId) ?? [];
      members.push(project);
      grouped.set(rootId, members);
    }
    const result: ProjectGroup[] = [];
    for (const [rootId, members] of grouped) {
      const root = byId.get(rootId) ?? members.find((item) => !item.parentProjectId) ?? members[0];
      if (!root) continue;
      const revisions = members.filter((item) => item.id !== root.id)
        .sort((a, b) => (a.revisionNumber ?? 0) - (b.revisionNumber ?? 0));
      result.push({ root, revisions });
    }
    return result.sort((a, b) =>
      (Date.parse(b.root.createdAt ?? b.root.updatedAt) || 0) -
      (Date.parse(a.root.createdAt ?? a.root.updatedAt) || 0),
    );
  }, [projects]);

  const visibleGroups = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase("id-ID");
    if (!query) return groups;
    return groups.flatMap((group) => {
      const rootMatches = group.root.name.toLocaleLowerCase("id-ID").includes(query);
      const revisions = group.revisions.filter((item) => item.name.toLocaleLowerCase("id-ID").includes(query));
      return rootMatches || revisions.length ? [{ root: group.root, revisions: rootMatches ? group.revisions : revisions }] : [];
    });
  }, [groups, searchQuery]);

  if (loading) return <AppPageState title="Memuat proyek" detail="Daftar proyek sedang disiapkan." />;
  if (error) return <AppPageState title="Proyek belum dapat dimuat" detail={error} tone="error" actionLabel="Coba lagi" onAction={() => void loadProjects()} />;

  const visibleCount = visibleGroups.reduce((sum, group) => sum + 1 + group.revisions.length, 0);
  const renderProject = (project: ProjectSummary, isRevision = false) => (
    <article className={`project-list-row${isRevision ? " project-revision-row" : ""}`} key={project.id}>
      <span className="project-list-icon" aria-label={isRevision ? `Revisi ${project.revisionNumber ?? 1}` : "Proyek asli"}>
        {isRevision ? `R${project.revisionNumber ?? 1}` : "▤"}
      </span>
      <span className="project-list-main">
        <strong>{project.name}</strong>
        <small>{isRevision ? `Revisi ${project.revisionNumber ?? ""} · ` : "Proyek asli · "}{project.modelCount} model kusen · oleh {project.createdBy ?? "Pengguna"}</small>
      </span>
      <span className="project-list-date">Dibuat {formatDate(project.createdAt ?? project.updatedAt)}</span>
      <div className="project-list-actions">
        <button className="secondary-button" type="button" aria-label={`Buat revisi dari ${project.name}`} disabled={cloningProjectId !== null} onClick={() => void cloneProject(project)}>
          {cloningProjectId === project.id ? "Menyalin…" : "＋ Revisi"}
        </button>
        <button className="secondary-button" type="button" aria-label={`Edit ${project.name}`} onClick={() => navigate(`/calculator?project=${encodeURIComponent(project.id)}`)}>Edit</button>
        <button className="secondary-button" type="button" aria-label={`Cetak ${project.name}`} onClick={() => navigate(`/projects/${encodeURIComponent(project.id)}/print`)}>Cetak</button>
        <button className="secondary-button project-delete-button" type="button" aria-label={`Hapus ${project.name}`} onClick={() => { setActionError(null); setPendingDelete(project); }}>Hapus</button>
      </div>
    </article>
  );

  return (
    <section className="page-content">
      <div className="page-heading-row">
        <div className="page-intro">
          <p className="eyebrow">ARSIP PERHITUNGAN</p>
          <h1>Proyek</h1>
          <p className="page-description">Proyek asli dan seluruh revisinya dikelompokkan bersama. Membuat revisi tidak mengubah proyek sumber.</p>
        </div>
        <button className="primary-button" type="button" onClick={() => navigate("/calculator")}>＋ Buat perhitungan</button>
      </div>

      {projects.length === 0 ? (
        <div className="projects-empty">
          <span className="projects-empty-art" aria-hidden="true">▤</span>
          <h2>Belum ada proyek tersimpan</h2>
          <p>Buat perhitungan baru, lalu simpan agar bisa dibuka kembali di sini.</p>
          <button className="secondary-button" type="button" onClick={() => navigate("/calculator")}>Mulai hitung</button>
        </div>
      ) : (
        <>
          <div className="projects-toolbar">
            <label className="project-search">
              <span className="project-search-icon" aria-hidden="true">⌕</span>
              <input type="search" aria-label="Cari proyek" placeholder="Cari nama proyek..." value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} />
              {searchQuery && <button className="project-search-clear" type="button" aria-label="Hapus pencarian" onClick={() => setSearchQuery("")}>×</button>}
            </label>
            <span className="project-search-count">{searchQuery.trim() ? `${visibleCount} dari ${projects.length} proyek` : `${projects.length} proyek`}</span>
          </div>
          {visibleGroups.length > 0 ? (
            <div className="project-list">
              {visibleGroups.map((group) => (
                <div className="project-version-group" key={group.root.id}>
                  {renderProject(group.root)}
                  {group.revisions.length > 0 && (
                    <div className="project-version-tools">
                      <span>{group.revisions.length} revisi tersimpan</span>
                      <button
                        className="secondary-button"
                        type="button"
                        disabled={comparing}
                        onClick={() => void compareVersions(group.root, group.revisions[group.revisions.length - 1])}
                      >
                        {comparing ? "Memuat…" : "Bandingkan asli vs revisi terbaru"}
                      </button>
                    </div>
                  )}
                  {group.revisions.map((revision) => renderProject(revision, true))}
                </div>
              ))}
            </div>
          ) : (
            <div className="projects-empty projects-no-results">
              <h2>Proyek tidak ditemukan</h2>
              <p>Coba kata kunci lain atau hapus pencarian.</p>
              <button className="secondary-button" type="button" onClick={() => setSearchQuery("")}>Hapus pencarian</button>
            </div>
          )}
        </>
      )}
      {actionError && !pendingDelete && <div className="notice-banner error" role="alert">{actionError}</div>}
      {comparison && (() => {
        const originalTotal = estimateProjectTotal(comparison.original);
        const revisionTotal = estimateProjectTotal(comparison.revision);
        const delta = revisionTotal - originalTotal;
        const money = (value: number) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value);
        return <div className="formula-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setComparison(null); }}>
          <section className="formula-create-modal" role="dialog" aria-modal="true" aria-labelledby="compare-project-title">
            <p className="eyebrow">PERBANDINGAN VERSI</p>
            <h2 id="compare-project-title">Proyek asli vs revisi</h2>
            <div className="project-compare-grid">
              <div><small>ASLI</small><strong>{comparison.original.name}</strong><span>{comparison.original.lines.length} model kusen</span><b>{money(originalTotal)}</b></div>
              <div><small>REVISI</small><strong>{comparison.revision.name}</strong><span>{comparison.revision.lines.length} model kusen</span><b>{money(revisionTotal)}</b></div>
            </div>
            <div className="project-compare-delta"><span>Selisih estimasi total</span><strong>{delta > 0 ? "+" : ""}{money(delta)}</strong></div>
            <p className="page-description">Perhitungan menggunakan snapshot kuantitas dan harga pada masing-masing versi. Item tanpa harga tidak dijumlahkan.</p>
            <div className="formula-modal-actions"><button className="secondary-button" type="button" onClick={() => setComparison(null)}>Tutup</button></div>
          </section>
        </div>;
      })()}
      {pendingDelete && <div className="formula-modal-backdrop formula-confirm-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && deletingProjectId === null) setPendingDelete(null); }}>
        <section className="formula-create-modal formula-confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-project-title" aria-describedby="delete-project-description">
          <p className="eyebrow">ARSIP PROYEK</p>
          <h2>Hapus proyek ini?</h2>
          <p id="delete-project-description">Proyek <strong>{pendingDelete.name}</strong> beserta rincian model dan harga tersimpannya akan dihapus. Tindakan ini tidak bisa dibatalkan.</p>
          {actionError && <div className="notice-banner error" role="alert">{actionError}</div>}
          <div className="formula-modal-actions formula-confirm-actions">
            <button className="secondary-button" type="button" disabled={deletingProjectId !== null} onClick={() => setPendingDelete(null)}>Batal</button>
            <button className="primary-button formula-danger-button" type="button" disabled={deletingProjectId !== null} onClick={() => void deleteProject(pendingDelete)}>{deletingProjectId === pendingDelete.id ? <><span className="button-spinner" />Menghapus…</> : "Ya, hapus proyek"}</button>
          </div>
        </section>
      </div>}
    </section>
  );
}
