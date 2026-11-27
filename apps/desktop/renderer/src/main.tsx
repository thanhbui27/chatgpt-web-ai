import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { DesktopState } from '../../api';
import type { AgentAction, ActionResult } from '../../../../packages/protocol/actions';
import './style.css';

const labels: Record<string, string> = { LOGGED_OUT: 'Not connected', LOGIN_REQUIRED: 'Login required', LOGGED_IN: 'Connected', SESSION_EXPIRED: 'Session expired', UNKNOWN: 'Checking login…', CONNECTING: 'Opening browser…', WAITING: 'Waiting for response…', ERROR: 'Provider error' };
const pretty = (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value, null, 2);
const title = (action: AgentAction) => action.type.toLowerCase().replaceAll('_', ' ');
function App() {
  const [state, setState] = useState<DesktopState>({ provider: { state: 'LOGGED_OUT' }, connecting: false, running: false, history: [] });
  const [prompt, setPrompt] = useState(''); const [error, setError] = useState(''); const [reply, setReply] = useState('');
  const [tab, setTab] = useState<'changes' | 'terminal' | 'events'>('changes');
  const tail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!window.workbench) { setError('Open this interface through the Electron desktop application using npm run dev.'); return; }
    const off = window.workbench.subscribe(setState);
    void window.workbench.snapshot().then(setState).catch(e => setError(String(e))); return off;
  }, []);
  useEffect(() => { tail.current?.scrollIntoView({ behavior: 'smooth' }); }, [state.session?.actions.length]);
  useEffect(() => { setReply(''); }, [state.pending?.id]);
  const invoke = async (fn: () => Promise<unknown>) => { try { setError(''); await fn(); } catch (e) { setError(String(e)); } };
  const session = state.session;
  const changed = session?.results.filter(r => r.success && ['CREATE_FILE', 'APPLY_PATCH', 'MOVE_FILE', 'DELETE_FILE'].includes(r.type)).map(r => ({ id: r.actionId, data: r.output })) ?? [];
  const liveProcesses = (session?.processes as { processId: string; status: string; stdout: string; stderr: string }[] | undefined)?.filter(p => p.status === 'running') ?? [];
  const terminal = session?.results.filter(r => /COMMAND|BUILD|TEST|LINT|TYPECHECK|PROCESS|GIT_/.test(r.type)) ?? [];
  const start = () => invoke(async () => { await window.workbench.start(prompt); setPrompt(''); });
  return <div className="app">
    <aside className="sidebar">
      <div className="brand"><div className="brand-icon">w<span>_</span></div><div>Workbench<small>LOCAL CODING AGENT</small></div></div>
      <button className="workspace" onClick={() => void invoke(() => window.workbench.chooseWorkspace())} disabled={state.running}><span className="folder">▱</span><span>{state.workspace?.split(/[\\/]/).pop() ?? 'Open a workspace'}<small>{state.workspace ?? 'Choose a local project'}</small></span><span>⌄</span></button>
      <div className="section-label">PROVIDER</div>
      <select aria-label="AI provider" value="chatgpt-web" onChange={() => {}}><option value="chatgpt-web">ChatGPT Web</option><option disabled>Claude Web · Coming later</option><option disabled>Codex · Coming later</option><option disabled>OpenAI API · Coming later</option><option disabled>Local · Coming later</option></select>
      <div className="provider-status"><span className={`dot ${state.provider.state === 'LOGGED_IN' ? 'green' : state.provider.state === 'ERROR' ? 'red' : ''}`}/>{labels[state.provider.state]}</div>
      <button className="connect" disabled={state.running || state.connecting} onClick={() => void invoke(() => window.workbench.connect())}>{state.connecting ? 'Waiting for browser…' : state.provider.state === 'LOGGED_IN' ? 'Check connection ↗' : 'Connect ChatGPT ↗'}</button>
      <button className="text-button" style={{ marginTop: 12, textAlign: 'left' }} disabled={state.running || state.connecting} onClick={() => void invoke(() => window.workbench.openLoginBrowser())}>Sign in with normal Edge ↗</button>
      {(state.connecting || ['LOGIN_REQUIRED', 'SESSION_EXPIRED'].includes(state.provider.state)) && <p className="hint">Complete login in the browser window. Connection is detected automatically. Keep the task tab open.</p>}
      <div className="history-title section-label">RECENT TASKS <span>{state.history.length}</span></div>
      <div className="history">{state.history.length ? state.history.map(item => <button className={`history-item ${session?.id === item.id ? 'selected' : ''}`} key={item.id} disabled={state.running} onClick={() => void invoke(() => window.workbench.loadSession(item.id))}><span>{item.status === 'completed' ? '✓' : '◷'}</span><div>{item.userRequest}<small>{item.status} · {new Date(item.updatedAt).toLocaleDateString()}</small></div></button>) : <p className="hint">Your task history will appear here.</p>}</div>
      <div className="sidebar-footer"><span className="dot green"/> Workspace tools run locally<small>Phase 1 · ChatGPT Web</small></div>
    </aside>
    <main>
      <header><div><span className="eyebrow">WORKSPACE /</span> {state.workspace?.split(/[\\/]/).pop() ?? 'Get started'}</div><span className={`badge ${session?.status === 'completed' ? 'success' : ''}`}>{state.running ? session?.status.replaceAll('_', ' ') : session?.status ?? 'Ready for a task'}</span></header>
      {(error || state.error || state.provider.message) && <div className="error-banner" role="alert">{error || state.error || state.provider.message}</div>}
      <div className="timeline">
        {!session && <div className="welcome"><div className="welcome-symbol">⌘</div><div className="eyebrow">YOUR REPOSITORY. YOUR TOOLS.</div><h1>Let’s build something.</h1><p>Choose a workspace, connect ChatGPT, and give your agent a task. Follow each action from the first file read to the final build.</p><div className="steps"><span><b>01</b> Open workspace</span><span><b>02</b> Connect provider</span><span><b>03</b> Describe a task</span></div><button className="example" onClick={() => setPrompt('Create a simple todo list on the existing home page. It should allow me to add todos, mark them complete, and remove them. Keep the implementation simple. Make sure the project builds successfully.')}><span>Try a first task</span>Build a simple todo list <span>↗</span></button></div>}
        {session && <><div className="task-heading"><span className="eyebrow">TASK · {new Date(session.createdAt).toLocaleTimeString()}</span><h2>{session.userRequest}</h2><p className="hint">{session.workspaceRoot}</p>{session.providerConversationRef && <button className="text-button" onClick={() => void invoke(() => window.workbench.openConversation())}>Open ChatGPT conversation ↗</button>}</div>
          {session.actions.map(action => <ActionCard key={action.id} action={action} result={session.results.find(r => r.actionId === action.id)} running={state.running}/>)}
          {state.running && <div className="working"><span className="pulse"/>{session.status === 'waiting_for_approval' ? 'Waiting for your approval' : session.status === 'waiting_for_user' ? 'Waiting for your answer' : labels[state.provider.state] ?? 'Working…'}</div>}
          {session.error && <div className="error-banner">{session.error}</div>}
          {session.status === 'completed' && <div className="completion"><span>✓</span> Task completed · {session.changedFiles.length} files changed</div>}
        </>}
        <div ref={tail}/>
      </div>
      <div className="composer-area"><div className="composer"><textarea aria-label="Coding task" placeholder="Describe what you want to build or fix…" value={prompt} onChange={event => setPrompt(event.target.value)} disabled={state.running} onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && prompt.trim() && state.workspace && !state.running && !state.connecting) void start(); }}/><div className="composer-footer"><span>▱ {state.workspace ? 'Workspace context included' : 'Select a workspace to begin'}</span>{state.running || state.connecting ? <button className="cancel" onClick={() => void invoke(() => window.workbench.cancel())}>■ Cancel</button> : <button className="primary" disabled={!prompt.trim() || !state.workspace} onClick={() => void start()}>Run task ↑</button>}</div></div><div className="composer-caption">File changes stay in your workspace. Commands require your approval. <span>Ctrl + Enter to run</span></div></div>
    </main>
    <aside className="inspector"><div className="inspector-heading">Task details <span>◫</span></div><section className="plan"><div className="section-label">CURRENT PLAN</div>{session?.plan.length ? session.plan.map(step => <div className={`plan-step ${step.status}`} key={step.id}><span>{step.status === 'completed' ? '✓' : step.status === 'in_progress' ? '◉' : step.status === 'failed' ? '×' : '○'}</span>{step.title}</div>) : <p className="hint">The agent’s plan will appear when it starts planning.</p>}</section>
      <div className="tabs">{(['changes', 'terminal', 'events'] as const).map(t => <button className={tab === t ? 'active' : ''} key={t} onClick={() => setTab(t)}>{t === 'changes' ? `Changes ${session?.changedFiles.length ?? 0}` : t}</button>)}</div>
      <div className="inspector-content">{tab === 'changes' && (changed.length ? changed.map(e => { const data = e.data as { path: string; source?: string; added?: number; removed?: number; diff?: string; truncated?: boolean }; return <details className="change" key={e.id} open><summary>{data.path}<span><i>+{data.added ?? 0}</i> <em>−{data.removed ?? 0}</em></span></summary>{data.source && <p>Moved from {data.source}</p>}{data.diff && <pre className="diff">{data.diff.split('\n').map((line, i) => <div key={i} className={line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : ''}>{line || ' '}</div>)}</pre>}{data.truncated && <small>Diff truncated</small>}</details>; }) : <div className="empty-detail">No file changes yet<small>Edits and diffs appear here as the agent works.</small></div>)}
        {tab === 'terminal' && <>{liveProcesses.map(p => <details open key={p.processId}><summary>Running · {p.processId.slice(0, 13)}</summary><pre>{p.stdout}{p.stderr}</pre></details>)}{terminal.length ? terminal.map(r => <details open key={r.actionId}><summary>{r.type} <span>{r.success ? '✓' : '×'}</span></summary><pre>{pretty(r.output ?? r.error)}</pre></details>) : !liveProcesses.length && <div className="empty-detail">No command output yet</div>}</>}
        {tab === 'events' && session?.events.map(e => <details key={e.id}><summary>{e.type}<small>{new Date(e.at).toLocaleTimeString()}</small></summary><pre>{pretty(e.data)}</pre></details>)}
      </div>
    </aside>
    {state.pending && <div className="modal-backdrop"><section className="modal" role="dialog" aria-modal="true" aria-labelledby="dialog-title"><div className="eyebrow">{state.pending.kind === 'approval' ? `${state.pending.decision?.risk ?? 'REVIEW'} · PERMISSION REQUEST` : 'AGENT QUESTION'}</div><h2 id="dialog-title">{state.pending.kind === 'approval' ? 'Review this action' : 'Your input is needed'}</h2><p>{state.pending.message}</p>{state.pending.action && <><pre>{state.pending.decision?.command ?? pretty(state.pending.action)}</pre>{state.pending.action.reason && <p>{state.pending.action.reason}</p>}<small>Workspace: {state.workspace}</small></>}{state.pending.kind === 'question' && <textarea aria-label="Your answer" value={reply} onChange={e => setReply(e.target.value)} autoFocus/>}<div className="modal-actions">{state.pending.kind === 'approval' ? <><button onClick={() => void invoke(() => window.workbench.answer(state.pending!.id, false))}>Deny</button><button className="primary" onClick={() => void invoke(() => window.workbench.answer(state.pending!.id, true))}>Allow once</button></> : <button className="primary" disabled={!reply.trim()} onClick={() => void invoke(() => window.workbench.answer(state.pending!.id, reply))}>Send answer</button>}</div></section></div>}
  </div>;
}
function ActionCard({ action, result, running }: { action: AgentAction; result?: ActionResult; running: boolean }) {
  const summary = 'path' in action.args ? action.args.path : 'command' in action.args ? action.args.command : 'summary' in action.args ? action.args.summary : 'message' in action.args ? action.args.message : 'paths' in action.args ? action.args.paths.join(', ') : undefined;
  return <details className={`action-card ${result ? result.success ? 'passed' : 'failed' : ''}`} open={action.type === 'DONE' || !!result?.error}><summary><span className="action-status">{result ? result.success ? '✓' : '×' : running ? '◌' : '–'}</span><span className="action-title">{title(action)}{summary && <small>{summary}</small>}</span><span className="duration">{result ? `${(result.metadata.durationMs / 1000).toFixed(1)}s` : running ? 'pending' : 'interrupted'}</span><span className="chevron">⌄</span></summary><div className="action-body">{action.reason && <p>{action.reason}</p>}<div className="section-label">ACTION · {action.id}</div><pre>{pretty(action.args)}</pre>{result && <><div className="section-label">{result.success ? 'RESULT' : 'ERROR'}{result.metadata.truncated && ' · TRUNCATED'}</div><pre>{pretty(result.error ?? result.output)}</pre>{result.error && result.output !== undefined && <pre>{pretty(result.output)}</pre>}</>}</div></details>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
