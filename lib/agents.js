// 本机 Agent 适配层：检测已安装的 Agent CLI，写入 MCP 配置，实测「无界面运行 + 调用 AgentSlide 工具」，
// 并统一解析各家的流式输出。自动适配 / 自动改写都通过这里调用用户自己的 Agent。
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFileSync } = require('child_process');

const HOME = os.homedir();
let loginPath = null;
function basePath() {
  if (loginPath === null) {
    try { loginPath = execFileSync('/bin/zsh', ['-lic', 'printf %s "$PATH"'], { timeout: 6000, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { loginPath = ''; }
  }
  const extra = [path.join(HOME, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  return [...new Set([...(loginPath || process.env.PATH || '').split(':'), ...extra].filter(Boolean))].join(':');
}
function which(bin) {
  for (const d of basePath().split(':')) {
    const p = path.join(d, bin);
    try { if (fs.statSync(p).isFile()) return p; } catch {}
  }
  return null;
}
function cleanEnv() {
  const env = { ...process.env, PATH: basePath() };
  for (const k of Object.keys(env)) if (/^(ELECTRON_|CLAUDECODE$|CLAUDE_CODE_(ENTRYPOINT|SESSION|CHILD|MESSAGING)|CLAUDE_CONFIG_DIR$)/.test(k)) delete env[k];
  return env;
}

// 已知 Agent。model 候选用于「连接测试」时自动寻找可用模型（null = Agent 自己的默认模型）
const DEFS = [
  { id: 'claude', name: 'Claude Code', kind: 'claude', bin: 'claude', models: [null, 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5', 'claude-sonnet-4-5'], login: '在终端运行 claude，按提示登录；如果你用包装命令启动 Claude Code，在「启动命令」里填完整命令' },
  { id: 'codex', name: 'Codex', kind: 'codex', bin: 'codex', models: [null, 'gpt-5.5', 'gpt-5'], login: '在终端运行 codex login' },
];

// 启动命令：默认就是 Agent 本身；用户可以填包装命令（例如「my-wrapper claude」），按空格拆成可执行文件 + 前置参数
function resolveLauncher(def, launcher) {
  const txt = String(launcher || '').trim();
  if (!txt) { const p = which(def.bin); return p ? { cmd: p, pre: [] } : null; }
  const parts = txt.match(/"[^"]*"|'[^']*'|\S+/g).map((x) => x.replace(/^["']|["']$/g, '').replace(/^~(?=\/|$)/, HOME));
  const cmd = parts[0].includes('/') ? (fs.existsSync(parts[0]) ? parts[0] : null) : which(parts[0]);
  return cmd ? { cmd, pre: parts.slice(1) } : null;
}

function detect(launchers = {}) {
  const out = [];
  for (const d of DEFS) {
    const r = resolveLauncher(d, launchers[d.id]);
    if (!r) continue;
    out.push({ id: d.id, name: d.name, kind: d.kind, path: [r.cmd, ...r.pre].join(' '), login: d.login, launcher: launchers[d.id] || '' });
  }
  return out;
}
const defOf = (id) => DEFS.find((d) => d.id === id);

// ---------- MCP 配置 ----------
function mcpEntry(appExec, serverJs) {
  return { command: appExec, args: [serverJs], env: { ELECTRON_RUN_AS_NODE: '1', ...(process.env.AGENTSLIDE_ROOT ? { AGENTSLIDE_ROOT: process.env.AGENTSLIDE_ROOT } : {}) } };
}
function run(cmd, args, { timeout = 30000, env } = {}) {
  return new Promise((resolve) => {
    const c = spawn(cmd, args, { env: env || cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const t = setTimeout(() => c.kill('SIGKILL'), timeout);
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (err += d));
    c.on('close', (code) => { clearTimeout(t); resolve({ code, out, err }); });
    c.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out, err: e.message }); });
  });
}
// 用 Agent 自己的命令写入用户级 MCP 配置（不碰其它服务）
async function installMcp(id, entry, launcher) {
  const d = defOf(id);
  if (!d) throw new Error('未知 Agent');
  const envArgs = Object.entries(entry.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  if (d.kind === 'claude') {
    const l = resolveLauncher(d, launcher);
    if (!l) throw new Error('没有找到 claude 命令');
    await run(l.cmd, [...l.pre, 'mcp', 'remove', '-s', 'user', 'agentslide']);
    const r = await run(l.cmd, [...l.pre, 'mcp', 'add', '-s', 'user', ...envArgs, 'agentslide', '--', entry.command, ...entry.args]);
    if (r.code !== 0) throw new Error((r.err || r.out).trim().split('\n').slice(-2).join(' ') || 'claude mcp add 失败');
    return '已写入 Claude Code 的用户级 MCP 配置';
  }
  if (d.kind === 'codex') {
    const codex = which('codex');
    await run(codex, ['mcp', 'remove', 'agentslide']);
    const r = await run(codex, ['mcp', 'add', 'agentslide', ...Object.entries(entry.env).flatMap(([k, v]) => ['--env', `${k}=${v}`]), '--', entry.command, ...entry.args]);
    if (r.code !== 0) throw new Error((r.err || r.out).trim().split('\n').slice(-2).join(' ') || 'codex mcp add 失败');
    return '已写入 Codex 配置（~/.codex/config.toml）';
  }
  throw new Error('该 Agent 需要手动配置');
}

// ---------- 无界面运行 ----------
function buildCommand({ agent, prompt, model, entry, custom, launcher }) {
  if (agent === 'custom') {
    const f = path.join(os.tmpdir(), `agentslide-prompt-${Date.now()}.md`);
    fs.writeFileSync(f, prompt);
    const tpl = (custom || '').trim();
    if (!tpl) throw new Error('自定义命令为空');
    const cmdline = tpl.replace(/\{prompt_file\}/g, JSON.stringify(f)).replace(/\{model\}/g, model || '');
    return { cmd: '/bin/zsh', args: ['-lc', cmdline], kind: 'text' };
  }
  const d = defOf(agent);
  const l = d && resolveLauncher(d, launcher);
  if (!d || !l) throw new Error(`没有找到 ${d ? d.name : agent}${launcher ? `（启动命令：${launcher}）` : ''}`);
  if (d.kind === 'claude') {
    const cfg = path.join(os.tmpdir(), `agentslide-mcp-${process.pid}-${Date.now()}.json`);
    fs.writeFileSync(cfg, JSON.stringify({ mcpServers: { agentslide: { type: 'stdio', ...entry } } }));
    return {
      cmd: l.cmd, kind: 'claude', cleanup: [cfg],
      args: [...l.pre, '-p', prompt, '--output-format', 'stream-json', '--verbose', '--mcp-config', cfg, '--strict-mcp-config',
        '--allowedTools', 'mcp__agentslide', 'Read', 'Glob', 'Grep',
        '--disallowedTools', 'Bash', 'Edit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Task',
        ...(model ? ['--model', model] : [])],
    };
  }
  if (d.kind === 'codex') {
    const toml = (v) => JSON.stringify(v);
    return {
      cmd: l.cmd, kind: 'codex',
      args: [...l.pre, 'exec', prompt, '--json', '--skip-git-repo-check', '-s', 'read-only',
        '-c', `mcp_servers.agentslide.command=${toml(entry.command)}`, '-c', `mcp_servers.agentslide.args=${toml(entry.args)}`,
        '-c', `mcp_servers.agentslide.env={${Object.entries(entry.env).map(([k, v]) => `${k}=${toml(v)}`).join(',')}}`,
        '-c', 'mcp_servers.agentslide.startup_timeout_sec=30', '-c', 'approval_policy="never"',
        ...(model ? ['-m', model] : [])],
    };
  }
  throw new Error('不支持的 Agent');
}

// 把各家输出统一成事件：init / tool / text / retry / result
function parser(kind) {
  let lastText = '';
  return (line) => {
    if (kind === 'text') { lastText = line; return [{ type: 'text', text: line }]; }
    let m;
    try { m = JSON.parse(line); } catch { return []; }
    const ev = [];
    if (kind === 'claude') {
      if (m.type === 'system' && m.subtype === 'init') ev.push({ type: 'init', model: m.model, mcp: (m.mcp_servers || []).map((x) => ({ name: x.name, ok: x.status === 'connected', status: x.status })) });
      else if (m.type === 'system' && m.subtype === 'api_retry') ev.push({ type: 'retry', text: `接口返回 ${m.error_status || ''} ${m.error || ''}`.trim(), attempt: +m.attempt, max: +m.max_retries, status: +m.error_status || 0 });
      else if (m.type === 'assistant' && m.message && Array.isArray(m.message.content)) {
        for (const c of m.message.content) {
          if (c.type === 'tool_use') ev.push({ type: 'tool', name: String(c.name).replace(/^mcp__agentslide__/, ''), input: c.input });
          else if (c.type === 'text' && c.text.trim()) ev.push({ type: 'text', text: c.text.trim() });
        }
      } else if (m.type === 'result') ev.push({ type: 'result', ok: !m.is_error, text: m.result || '', cost: m.total_cost_usd });
    } else if (kind === 'codex') {
      if (m.type === 'thread.started') ev.push({ type: 'init', model: null, mcp: [] });
      else if (m.type === 'error') ev.push({ type: 'retry', text: m.message, attempt: 0, max: 0, status: 0 });
      else if ((m.type === 'item.started' || m.type === 'item.completed') && m.item) {
        const it = m.item;
        if (it.type === 'mcp_tool_call' && m.type === 'item.started') ev.push({ type: 'tool', name: it.tool, input: it.arguments });
        else if (it.type === 'agent_message' && m.type === 'item.completed') { lastText = it.text; ev.push({ type: 'text', text: it.text }); }
        else if (it.type === 'error') ev.push({ type: 'retry', text: it.message, attempt: 0, max: 0, status: 0 });
      } else if (m.type === 'turn.completed') ev.push({ type: 'result', ok: true, text: lastText });
      else if (m.type === 'turn.failed') ev.push({ type: 'result', ok: false, text: (m.error && m.error.message) || '运行失败' });
    }
    return ev;
  };
}

// 启动一次运行；onEvent 收到统一事件；返回 { child, done: Promise<{ok, text, error, code}> }
function start({ agent, prompt, model, entry, custom, launcher, cwd, onEvent }) {
  const c = buildCommand({ agent, prompt, model, entry, custom, launcher });
  const child = spawn(c.cmd, c.args, { cwd: cwd || HOME, env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  const parse = parser(c.kind);
  let buf = '', errBuf = '', result = null;
  const done = new Promise((resolve) => {
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        for (const e of parse(line)) { if (e.type === 'result') result = e; onEvent && onEvent(e); }
      }
    });
    child.stderr.on('data', (d) => { errBuf = (errBuf + d.toString()).slice(-8000); });
    child.on('error', (e) => resolve({ ok: false, error: e.message, code: -1 }));
    child.on('close', (code, sig) => {
      for (const f of c.cleanup || []) fs.rm(f, () => {});
      if (c.kind === 'text' && !result) result = { ok: code === 0, text: '' };
      const ok = !!(result && result.ok) && code === 0;
      resolve({ ok, text: result ? result.text : '', code, signal: sig, error: ok ? null : explain((result && !result.ok && result.text) || errBuf || `退出码 ${code}`) });
    });
  });
  return { child, done };
}

function explain(msg) {
  const s = String(msg || '');
  if (/not logged in|please run \/login|login/i.test(s) && !/logged in as/i.test(s)) return '没有登录：' + s.trim().split('\n').pop();
  if (/ECONNREFUSED|Connection refused|error sending request|ENOTFOUND|network/i.test(s)) return '连不上模型服务（网络或代理问题）：' + s.trim().split('\n').pop().slice(0, 200);
  if (/No available channel|model.*not.*(found|exist|available)|invalid model|unknown model/i.test(s)) return '模型不可用：' + s.trim().split('\n').pop().slice(0, 200);
  return s.trim().split('\n').slice(-3).join('\n').slice(0, 600);
}

// ---------- 连接测试：真实跑一次，确认能无界面运行并调用 AgentSlide 工具；不通就换模型 ----------
async function test({ agent, entry, custom, launcher, preferModel, onStep }) {
  const d = defOf(agent);
  const candidates = agent === 'custom' ? [preferModel || null] : [...new Set([preferModel || null, ...(d ? d.models : [null])])];
  const prompt = '这是 AgentSlide 的连接测试。请调用 agentslide MCP 的 get_app_state 工具（不需要参数），然后只回复一行：AGENTSLIDE_OK';
  const tried = [];
  for (const model of candidates) {
    const label = model || '默认模型';
    onStep && onStep({ step: 'run', model: label, text: `用「${label}」无界面运行…` });
    let calledTool = false, mcpOk = null, retries = 0, actualModel = null;
    const h = start({
      agent, prompt, model, entry, custom, launcher, onEvent: (e) => {
        if (e.type === 'init') { actualModel = e.model; const a = (e.mcp || []).find((x) => x.name === 'agentslide'); if (a) mcpOk = a.ok; }
        if (e.type === 'tool' && /get_app_state/.test(e.name)) calledTool = true;
        if (e.type === 'retry') { retries++; onStep && onStep({ step: 'retry', model: label, text: e.text }); if (retries >= 2) h.child.kill('SIGTERM'); }
      },
    });
    const timer = setTimeout(() => h.child.kill('SIGTERM'), 120000);
    const r = await h.done;
    clearTimeout(timer);
    const ok = r.ok && /AGENTSLIDE_OK/.test(r.text || '') && (calledTool || agent === 'custom');
    tried.push({ model: label, ok, error: ok ? null : (retries >= 2 ? '模型服务连续报错（' + (r.error || '重试中被终止') + '）' : r.error || (calledTool ? '没有按要求回复' : (mcpOk === false ? 'AgentSlide MCP 没有连上' : '没有调用 AgentSlide 工具'))) });
    if (ok) return { ok: true, model, actualModel, tried };
    if (r.error && /没有登录/.test(r.error)) break; // 没登录换模型也没用
  }
  return { ok: false, tried };
}

module.exports = { detect, installMcp, start, test, mcpEntry, explain, cleanEnv, basePath, DEFS };
