import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ClientError,
  type ThreeWayDiffResultDto,
  type WorkspaceDocDto,
  type WorkspaceDocKindDto,
  type WorkspaceDocListDto,
  type WorkspaceSearchHitDto,
} from '../api/client.js';
import { useService } from '../api/query.js';
import { useLocale } from '../i18n/LocaleProvider.js';
import { SafeMarkdown } from './shared.js';
import { ThreeWayDiffViewer } from './ThreeWayDiffViewer.js';
import './workspace.css';

export interface MarkdownWorkspacePanelProps {
  defaultKind?: WorkspaceDocKindDto;
  enableThreeWayDiff?: boolean;
  title?: string;
}

const KINDS: Array<'all' | WorkspaceDocKindDto> = ['all', 'knowledge', 'standard', 'candidate', 'case', 'other'];
type KindFilter = (typeof KINDS)[number];
type WorkspaceBinding = { workspaceDir: string; workspaceIdentity: string };
type OpenDocument = { doc: WorkspaceDocDto; workspace: WorkspaceBinding };
type NewDocument = { workspace: WorkspaceBinding; kind: KindFilter; path: string; title: string };
type PanelError = { message: string; action?: 'refresh' | 'reload' };

const COPY = {
  zh: {
    heading: '本机原稿',
    browse: '浏览所有分类',
    noFiles: '此分类还没有原稿。新建一篇，或将 Markdown 文件放入工作区。',
    noMatches: '没有匹配的原稿。试试其他关键词，或重置搜索。',
    subtitle: '原稿保存在本机，可随时用其他编辑器打开。',
    kinds: {
      all: '全部',
      knowledge: '知识',
      standard: '标准',
      candidate: '候选',
      case: '案例',
      other: '其他',
    },
    searchPlaceholder: '搜索原稿标题、标签或正文',
    searchBtn: '搜索原稿',
    clearSearch: '重置',
    syncBtn: '重建索引',
    newDocBtn: '新建 .md 原稿',
    pathLabel: '相对路径 (例如 knowledge/note.md)',
    docTitleLabel: '文档标题',
    createBtn: '创建并保存',
    cancelBtn: '取消',
    loading: '加载工作区文档中...',
    empty: '没有符合条件的原稿。可以新建一篇，或将 .md 文件放入工作区目录。',
    editMode: '编辑原文',
    previewMode: 'Markdown 预览',
    saveBtn: '保存原稿',
    reloadBtn: '重新读取',
    refreshBtn: '刷新文件列表',
    deleteBtn: '删除',
    compareBtn: '三方 Diff 比对',
    runDiffBtn: '计算三方 Diff',
    baseInput: '基线版本 (Base Markdown)',
    incomingInput: '外部待合并版本 (Incoming Markdown)',
    conflictBanner: '保存失败：磁盘文件已被外部修改（SHA-256 冲突），请先查看三方 Diff 或重新读取磁盘版本。',
    deleteConflict: '文件已在磁盘上发生变化。请重新读取后再删除。',
    createConflict: '该路径已有文件。请输入其他路径或打开现有文件。',
    directoryChanged: 'Markdown 目录已变更。请刷新文件列表，并在重新打开文档或新建文件前复制草稿。',
    directoryUnavailable: 'Markdown 目录当前不可用。恢复目录访问后请刷新文件列表。',
    savedNotice: '已保存到本机，搜索结果已更新。',
    syncedNotice: (n: number, r: number, t: number) => `索引已同步：更新 ${n}，移除 ${r}，共 ${t} 篇文档。`,
    noService: '本地工作区服务尚未挂载。',
  },
  en: {
    heading: 'Local documents',
    browse: 'Browse all categories',
    noFiles: 'No documents in this category yet. Create one or add Markdown files to your workspace.',
    noMatches: 'No matching documents. Try a different search or reset it.',
    subtitle: 'These files stay on this computer. Open them in any Markdown editor.',
    kinds: {
      all: 'All',
      knowledge: 'Knowledge',
      standard: 'Standards',
      candidate: 'Candidates',
      case: 'Cases',
      other: 'Other',
    },
    searchPlaceholder: 'Search titles, tags, or file content',
    searchBtn: 'Search',
    clearSearch: 'Reset',
    syncBtn: 'Sync Index',
    newDocBtn: 'New .md File',
    pathLabel: 'Relative Path (e.g. knowledge/note.md)',
    docTitleLabel: 'Document Title',
    createBtn: 'Create & Save',
    cancelBtn: 'Cancel',
    loading: 'Loading workspace Markdown files...',
    empty: 'No Markdown files found in this filter. Create one or place .md files inside your workspace folder.',
    editMode: 'Edit Raw .md',
    previewMode: 'Markdown Preview',
    saveBtn: 'Save .md',
    reloadBtn: 'Reload Disk',
    refreshBtn: 'Refresh File List',
    deleteBtn: 'Delete',
    compareBtn: '3-Way Diff',
    runDiffBtn: 'Compute 3-Way Diff',
    baseInput: 'Base Markdown',
    incomingInput: 'Incoming Markdown',
    conflictBanner: 'Save conflicted with external disk changes (SHA-256 mismatch). Review 3-way diff or reload.',
    deleteConflict: 'The file changed on disk. Reload it before deleting.',
    createConflict: 'A file already exists at this path. Choose another path or open the existing file.',
    directoryChanged: 'The Markdown directory changed. Refresh the file list and copy your draft before reopening a document or starting a new file.',
    directoryUnavailable: 'The Markdown directory is unavailable. Restore access and refresh the file list.',
    savedNotice: 'Saved Markdown file to disk and updated SQLite FTS5 index.',
    syncedNotice: (n: number, r: number, t: number) => `Index synced: ${n} updated, ${r} removed, ${t} total.`,
    noService: 'Workspace API is not attached in this view.',
  },
} as const;

function describeWorkspaceError(error: unknown, copy: (typeof COPY)[keyof typeof COPY]): PanelError {
  if (error instanceof ClientError) {
    if (error.code === 'WORKSPACE_DIRECTORY_CHANGED') return { message: copy.directoryChanged, action: 'refresh' };
    if (error.code === 'WORKSPACE_DIRECTORY_UNAVAILABLE') return { message: copy.directoryUnavailable, action: 'refresh' };
  }
  return { message: error instanceof Error ? error.message : String(error) };
}

function sameWorkspace(binding: WorkspaceBinding, active: WorkspaceBinding | undefined): boolean {
  return binding.workspaceDir === active?.workspaceDir && binding.workspaceIdentity === active.workspaceIdentity;
}

function defaultFolderFor(kind: KindFilter): string {
  if (kind === 'standard') return 'standards/new-standard.md';
  if (kind === 'candidate') return 'candidates/new-candidate.md';
  if (kind === 'case') return 'cases/new-case.md';
  return 'knowledge/new-note.md';
}

function buildStarterMarkdown(title: string, kind: KindFilter): string {
  const safeKind = kind === 'all' ? 'knowledge' : kind;
  return `---\ntitle: ${title || 'Untitled Note'}\nkind: ${safeKind}\ntags: []\n---\n\n# ${title || 'Untitled Note'}\n\n`;
}

export function MarkdownWorkspacePanel({
  defaultKind = 'knowledge',
  enableThreeWayDiff = false,
  title,
}: MarkdownWorkspacePanelProps) {
  const { locale } = useLocale();
  const copy = COPY[locale];
  const service = useService() as { api?: ReturnType<typeof useService>['api'] } | null;
  const api = service?.api;
  const hasApi = Boolean(api && typeof api.listWorkspaceDocs === 'function');

  const [kindFilter, setKindFilter] = useState<KindFilter>(defaultKind);
  const [browsing, setBrowsing] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const [listing, setListing] = useState<WorkspaceDocListDto>();
  const workspaceDir = listing?.workspace_dir ?? '';
  const activeWorkspace = listing?.workspace_identity
    ? { workspaceDir, workspaceIdentity: listing.workspace_identity }
    : undefined;
  const [searchText, setSearchText] = useState('');
  const [searchResult, setSearchResult] = useState<{ workspace: WorkspaceBinding; kind: KindFilter; hits: WorkspaceSearchHitDto[] } | null>(null);
  const [editor, setEditor] = useState<OpenDocument | null>(null);
  const [draftContent, setDraftContent] = useState('');
  const [previewMode, setPreviewMode] = useState(false);
  const [loading, setLoading] = useState(false);
  const [documentBusy, setDocumentBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [operationError, setOperationError] = useState<PanelError | null>(null);
  const [listError, setListError] = useState<PanelError | null>(null);
  const listRequest = useRef<AbortController>(null);
  const [newDoc, setNewDoc] = useState<NewDocument | null>(null);

  const [diffOpen, setDiffOpen] = useState(false);
  const [diffBase, setDiffBase] = useState('');
  const [diffIncoming, setDiffIncoming] = useState('');
  const [diffResult, setDiffResult] = useState<ThreeWayDiffResultDto | null>(null);

  const loadList = useCallback(async (activeKind: KindFilter) => {
    if (!api || typeof api.listWorkspaceDocs !== 'function') return;
    listRequest.current?.abort();
    const request = new AbortController();
    listRequest.current = request;
    setLoading(true);
    setListError(null);
    try {
      const result = await api.listWorkspaceDocs(activeKind === 'all' ? {} : { kind: activeKind }, { signal: request.signal });
      if (request.signal.aborted) return;
      setListing(result);
    } catch (error) {
      if (request.signal.aborted) return;
      setListing(undefined);
      setListError(describeWorkspaceError(error, copy));
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [api, copy]);

  function showDocument(doc: WorkspaceDocDto, workspace: WorkspaceBinding) {
    setEditor({ doc, workspace });
    setDraftContent(doc.content);
    setDiffBase(doc.content);
    setDiffIncoming('');
    setDiffResult(null);
    setDiffOpen(false);
  }

  async function openDocument(docPath: string, workspace: WorkspaceBinding | undefined) {
    if (!api || typeof api.readWorkspaceDoc !== 'function' || !workspace || documentBusy) return;
    setOperationError(null);
    setStatusMessage(null);
    setDocumentBusy(true);
    try {
      const doc = await api.readWorkspaceDoc(docPath, workspace);
      showDocument(doc, workspace);
    } catch (error) {
      setOperationError(describeWorkspaceError(error, copy));
    } finally {
      setDocumentBusy(false);
    }
  }

  useEffect(() => {
    if (!hasApi) return;
    void loadList(kindFilter);
    return () => listRequest.current?.abort();
  }, [hasApi, kindFilter, loadList]);

  async function handleSearch(event: FormEvent) {
    event.preventDefault();
    if (!api || typeof api.searchWorkspaceDocs !== 'function' || !activeWorkspace) return;
    const trimmed = searchText.trim();
    if (!trimmed) {
      setSearchResult(null);
      return;
    }
    setOperationError(null);
    try {
      const response = await api.searchWorkspaceDocs(trimmed, {
        kind: kindFilter === 'all' ? undefined : kindFilter,
        limit: 40,
      });
      setSearchResult({ workspace: activeWorkspace, kind: kindFilter, hits: response.results });
    } catch (error) {
      setOperationError(describeWorkspaceError(error, copy));
    }
  }

  async function handleSync() {
    if (!api || typeof api.syncWorkspaceDocs !== 'function' || documentBusy) return;
    setOperationError(null);
    setDocumentBusy(true);
    try {
      const res = await api.syncWorkspaceDocs();
      setStatusMessage(copy.syncedNotice(res.synced, res.removed, res.total));
      setSearchResult(null);
      await loadList(kindFilter);
    } catch (error) {
      setOperationError(describeWorkspaceError(error, copy));
    } finally {
      setDocumentBusy(false);
    }
  }

  async function handleCreateDoc(event: FormEvent) {
    event.preventDefault();
    if (!api || typeof api.saveWorkspaceDoc !== 'function' || !newDoc || documentBusy) return;
    const targetPath = newDoc.path.trim();
    if (!targetPath) return;
    setOperationError(null);
    setStatusMessage(null);
    setDocumentBusy(true);
    try {
      const saved = await api.saveWorkspaceDoc({
        path: targetPath,
        content: buildStarterMarkdown(newDoc.title.trim() || targetPath, newDoc.kind),
        expected_sha256: null,
        workspace_dir: newDoc.workspace.workspaceDir,
        workspace_identity: newDoc.workspace.workspaceIdentity,
      });
      setNewDoc(null);
      showDocument(saved, newDoc.workspace);
      setStatusMessage(copy.savedNotice);
      await loadList(kindFilter);
    } catch (error) {
      setOperationError(error instanceof ClientError && error.code === 'WORKSPACE_DOC_CONFLICT'
        ? { message: copy.createConflict }
        : describeWorkspaceError(error, copy));
    } finally {
      setDocumentBusy(false);
    }
  }

  async function handleSave() {
    if (!api || typeof api.saveWorkspaceDoc !== 'function' || !editor || documentBusy) return;
    const { doc, workspace } = editor;
    setOperationError(null);
    setStatusMessage(null);
    setDocumentBusy(true);
    try {
      const saved = await api.saveWorkspaceDoc({
        path: doc.path,
        content: draftContent,
        expected_sha256: doc.sha256,
        workspace_dir: workspace.workspaceDir,
        workspace_identity: workspace.workspaceIdentity,
      });
      showDocument(saved, workspace);
      setStatusMessage(copy.savedNotice);
      await loadList(kindFilter);
    } catch (error) {
      if (error instanceof ClientError && error.code === 'WORKSPACE_DOC_CONFLICT') {
        setOperationError({ message: copy.conflictBanner, action: 'reload' });
        setDiffOpen(true);
        setDiffBase(doc.content);
        setDiffIncoming(draftContent);
        setDiffResult(null);
      } else {
        setOperationError(describeWorkspaceError(error, copy));
      }
    } finally {
      setDocumentBusy(false);
    }
  }

  async function handleDelete() {
    if (!api || typeof api.deleteWorkspaceDoc !== 'function' || !editor || documentBusy) return;
    const { doc, workspace } = editor;
    setOperationError(null);
    setStatusMessage(null);
    setDocumentBusy(true);
    try {
      await api.deleteWorkspaceDoc(doc.path, doc.sha256, workspace);
      setEditor(null);
      setDraftContent('');
      setDiffOpen(false);
      await loadList(kindFilter);
    } catch (error) {
      setOperationError(error instanceof ClientError && error.code === 'WORKSPACE_DOC_CONFLICT'
        ? { message: copy.deleteConflict, action: 'reload' }
        : describeWorkspaceError(error, copy));
    } finally {
      setDocumentBusy(false);
    }
  }

  async function handleComputeDiff() {
    if (!api || typeof api.diffWorkspaceDoc !== 'function' || !editor || documentBusy) return;
    const { doc, workspace } = editor;
    setOperationError(null);
    setDiffResult(null);
    setDocumentBusy(true);
    try {
      // Use the guarded read to compare with disk in the editor's directory.
      const current = await api.readWorkspaceDoc(doc.path, workspace)
        .then((diskDoc) => diskDoc.content)
        .catch((error: unknown) => {
          if (error instanceof ClientError && error.code === 'NOT_FOUND') return '';
          throw error;
        });
      const res = await api.diffWorkspaceDoc({
        path: doc.path,
        base: diffBase,
        current,
        incoming: diffIncoming,
      });
      setDiffResult(res);
    } catch (error) {
      setOperationError(describeWorkspaceError(error, copy));
    } finally {
      setDocumentBusy(false);
    }
  }

  const error = operationError ?? listError;
  const searchHits = searchResult && sameWorkspace(searchResult.workspace, activeWorkspace) && searchResult.kind === kindFilter
    ? searchResult.hits : null;
  const compact = !!workspaceDir && listing?.docs.length === 0 && kindFilter === defaultKind
    && !browsing && !searchHits && !searchText && !loading && !error && !editor;
  const displayedItems = searchHits
    ? searchHits.map((hit) => ({
      path: hit.path,
      kind: hit.kind,
      title: hit.title,
      tags: hit.tags,
      snippet: hit.snippet,
    }))
    : (listing?.docs ?? []).map((doc) => ({
      path: doc.path,
      kind: doc.kind,
      title: doc.title,
      tags: doc.tags,
      snippet: doc.summary,
    }));

  return (
    <section className="card workspace-panel" data-testid="markdown-workspace-panel" data-compact={compact}>
      <div className="workspace-toolbar">
        <div>
          <h2>{title ?? copy.heading}</h2>
          <p>{copy.subtitle}</p>
          {workspaceDir && !compact && <p className="workspace-doc-meta"><code>{workspaceDir}</code></p>}
        </div>
        {hasApi && (
          <div className="actions">
            {!compact && <button type="button" disabled={documentBusy} onClick={() => void handleSync()}>{copy.syncBtn}</button>}
            <button
              type="button"
              className={compact ? 'secondary' : 'primary'}
              disabled={documentBusy || !activeWorkspace}
              onClick={() => {
                if (!activeWorkspace) return;
                setNewDoc((previous) => previous ? null : {
                  workspace: activeWorkspace, kind: kindFilter, path: defaultFolderFor(kindFilter), title: '',
                });
              }}
            >
              {copy.newDocBtn}
            </button>
          </div>
        )}
      </div>

      {!hasApi && <p>{copy.noService}</p>}

      {hasApi && (
        <>
          {!compact && <div className="workspace-tabs" role="group">
            {KINDS.map((kind) => (
              <button
                key={kind}
                type="button"
                className="workspace-tab"
                aria-pressed={kindFilter === kind}
                disabled={documentBusy}
                onClick={() => {
                  setKindFilter(kind);
                  setBrowsing(true);
                  setSearchResult(null);
                }}
              >
                {copy.kinds[kind]}
              </button>
            ))}
          </div>}

          {!compact && <form className="workspace-toolbar" onSubmit={(e) => void handleSearch(e)}>
            <div className="workspace-search-form">
              <input
                aria-label={copy.searchPlaceholder}
                ref={searchInput}
                placeholder={copy.searchPlaceholder}
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
              />
              <button type="submit" disabled={!activeWorkspace}>{copy.searchBtn}</button>
              {searchHits && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchText('');
                    setSearchResult(null);
                  }}
                >
                  {copy.clearSearch}
                </button>
              )}
            </div>
          </form>}

          {newDoc && (
            <form className="workspace-new-form" onSubmit={(e) => void handleCreateDoc(e)}>
              <label>
                {copy.pathLabel}
                <input value={newDoc.path} disabled={documentBusy} required
                  onChange={(e) => setNewDoc({ ...newDoc, path: e.target.value })} />
              </label>
              <label>
                {copy.docTitleLabel}
                <input value={newDoc.title} disabled={documentBusy}
                  onChange={(e) => setNewDoc({ ...newDoc, title: e.target.value })} />
              </label>
              <div className="actions">
                <button type="submit" disabled={documentBusy}>{copy.createBtn}</button>
                <button type="button" disabled={documentBusy} onClick={() => setNewDoc(null)}>{copy.cancelBtn}</button>
              </div>
            </form>
          )}

          {error && (
            <div className="quota-alert" role="alert" data-testid="workspace-error">
              <p>{error.message}</p>
              {error.action === 'refresh' && (
                <button type="button" disabled={loading || documentBusy} onClick={() => {
                  setSearchResult(null);
                  setOperationError(null);
                  void loadList(kindFilter);
                }}>{copy.refreshBtn}</button>
              )}
              {error.action === 'reload' && editor && (
                <button type="button" disabled={documentBusy}
                  onClick={() => void openDocument(editor.doc.path, editor.workspace)}>{copy.reloadBtn}</button>
              )}
            </div>
          )}

          {statusMessage && <p role="status" data-testid="workspace-status">{statusMessage}</p>}
          {loading && <p role="status">{copy.loading}</p>}

          <div className="workspace-split">
            <div>
              {displayedItems.length === 0 ? (
                workspaceDir && !loading && !error && <div className="workspace-empty">
                  <p>{searchHits ? copy.noMatches : compact ? copy.noFiles : copy.empty}</p>
                  {compact && <button type="button" disabled={documentBusy} onClick={() => {
                    setBrowsing(true);
                    setKindFilter('all');
                    requestAnimationFrame(() => searchInput.current?.focus());
                  }}>{copy.browse}</button>}
                </div>
              ) : (
                <ul className="workspace-doc-list">
                  {displayedItems.map((item) => (
                    <li key={item.path}>
                      <button
                        type="button"
                        className="workspace-doc-item"
                        disabled={documentBusy || !activeWorkspace}
                        aria-current={editor && sameWorkspace(editor.workspace, activeWorkspace) && editor.doc.path === item.path ? 'true' : undefined}
                        onClick={() => void openDocument(item.path, activeWorkspace)}
                      >
                        <strong>{item.title}</strong>
                        <div className="workspace-doc-meta">
                          <code>{item.path}</code>
                          <span>[{item.kind}]</span>
                        </div>
                        {item.snippet && <div className="workspace-doc-meta">{item.snippet}</div>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              {editor && (
                <div>
                  <div className="workspace-toolbar">
                    <code>{editor.doc.path}</code>
                    <div className="actions">
                      <button type="button" onClick={() => setPreviewMode((p) => !p)}>
                        {previewMode ? copy.editMode : copy.previewMode}
                      </button>
                      <button type="button" disabled={documentBusy} onClick={() => void handleSave()}>{copy.saveBtn}</button>
                      <button type="button" disabled={documentBusy}
                        onClick={() => void openDocument(editor.doc.path, editor.workspace)}>{copy.reloadBtn}</button>
                      <button type="button" disabled={documentBusy} onClick={() => void handleDelete()}>{copy.deleteBtn}</button>
                      {enableThreeWayDiff && (
                        <button type="button" onClick={() => setDiffOpen((open) => !open)}>{copy.compareBtn}</button>
                      )}
                    </div>
                  </div>

                  {editor.workspace.workspaceDir !== workspaceDir && <p className="workspace-doc-meta"><code>{editor.workspace.workspaceDir}</code></p>}
                  {previewMode ? (
                    <div className="card">
                      <SafeMarkdown>{draftContent}</SafeMarkdown>
                    </div>
                  ) : (
                    <textarea
                      aria-label={editor.doc.path}
                      className="workspace-editor-area"
                      value={draftContent}
                      readOnly={documentBusy}
                      onChange={(e) => setDraftContent(e.target.value)}
                    />
                  )}
                </div>
              )}

              {editor && diffOpen && (
                <div className="workspace-new-form" data-testid="three-way-diff-drawer">
                  <label>
                    {copy.baseInput}
                    <textarea
                      rows={4}
                      className="workspace-editor-area"
                      value={diffBase}
                      onChange={(e) => setDiffBase(e.target.value)}
                    />
                  </label>
                  <label>
                    {copy.incomingInput}
                    <textarea
                      rows={4}
                      className="workspace-editor-area"
                      value={diffIncoming}
                      onChange={(e) => setDiffIncoming(e.target.value)}
                    />
                  </label>
                  <div className="actions">
                    <button type="button" disabled={documentBusy} onClick={() => void handleComputeDiff()}>{copy.runDiffBtn}</button>
                  </div>
                  {diffResult && (
                    <ThreeWayDiffViewer
                      diff={diffResult}
                      onApplyMerged={documentBusy ? undefined : (merged) => {
                        setDraftContent(merged);
                        setDiffOpen(false);
                      }}
                    />
                  )}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
