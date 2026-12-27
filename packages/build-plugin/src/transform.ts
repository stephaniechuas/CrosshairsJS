import { parse } from '@babel/parser';
import MagicString from 'magic-string';
import { createHash } from 'node:crypto';

export interface TransformOptions {
  mfe: string;
  ownerTeam: string;
  buildId: string;
  includeBodyHash?: boolean;
  /** File path relative to the project root, used in canonical ids (<mfe>::<relPath>#<symbol>). */
  relPath: string;
  /** Wrap callbacks handed to setTimeout/setInterval/queueMicrotask/requestAnimationFrame. */
  wrapScheduling?: boolean;
  /** Module every instrumented module imports for its side effect (the build plugin's manifest registration). */
  manifestModule?: string;
}

type Node = any;

/** Build-plugin release and the stamp format it writes (see @crosshairsjs/runtime version contract). */
export const PLUGIN_VERSION = '0.5.0';
export const STAMP_FORMAT_VERSION = 1;

const SCHEDULERS = new Set(['setTimeout', 'setInterval', 'queueMicrotask', 'requestAnimationFrame']);
/** Inline callbacks handed to these React hooks run outside the component's own frame (commit phase). */
const HOOKS = new Set(['useEffect', 'useLayoutEffect', 'useInsertionEffect', 'useCallback', 'useMemo']);

/** 8-char SHA-1 of the function text with comments and whitespace stripped (for local HMR edit diffs). */
export function bodyHash(src: string): string {
  const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1').replace(/\s+/g, '');
  return createHash('sha1').update(stripped).digest('hex').slice(0, 8);
}

function containsJsx(node: Node): boolean {
  let found = false;
  walk(node, (n) => { if (n.type === 'JSXElement' || n.type === 'JSXFragment') { found = true; return false; } return true; });
  return found;
}

function walk(node: Node, visit: (n: Node, parent: Node | null) => boolean | void, parent: Node | null = null): void {
  if (!node || typeof node.type !== 'string') return;
  if (visit(node, parent) === false) return;
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'leadingComments' || key === 'trailingComments' || key === 'innerComments' || key === 'extra') continue;
    const v = node[key];
    if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') walk(c, visit, node); }
    else if (v && typeof v.type === 'string') walk(v, visit, node);
  }
}

const isFn = (n: Node) => n && (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression');
const isCapital = (s: string) => /^[A-Z]/.test(s);
const decoratorName = (d: Node) => d.expression?.callee?.name ?? d.expression?.name;

/**
 * Stamps fnMeta provenance and wraps functions so the runtime can attribute seam calls.
 * Returns null when nothing was instrumented.
 */
export function transformSource(code: string, opts: TransformOptions): { code: string; map: any } | null {
  const isTs = /\.(c|m)?tsx?$/.test(opts.relPath);
  let ast: Node;
  try {
    ast = parse(code, {
      sourceType: 'module',
      plugins: [...(isTs ? (['typescript'] as const) : []), 'jsx', 'decorators-legacy', 'classProperties', 'topLevelAwait'] as any,
      errorRecovery: false,
    });
  } catch {
    return null; // never break a build because of instrumentation
  }
  const s = new MagicString(code);
  let count = 0;
  const any = isTs ? ': any' : '';

  const meta = (symbol: string, line: number, enclosing: string | null, kind: 'component' | 'function' | 'method', src: string) => {
    const parts = [`...__cxBase`, `file: ${JSON.stringify(opts.relPath)}`, `line: ${line}`, `symbol: ${JSON.stringify(symbol)}`, `enclosingComponent: ${JSON.stringify(enclosing)}`, `kind: ${JSON.stringify(kind)}`];
    if (opts.includeBodyHash) parts.push(`bodyHash: ${JSON.stringify(bodyHash(src))}`);
    return `{ ${parts.join(', ')} }`;
  };

  // Scope stack entries: { name, component }
  const visitBody = (node: Node, scope: Array<{ name: string; component: boolean }>) => {
    walk(node, (n, parent) => {
      if (n === node) return true;
      // Named function declaration.
      if (n.type === 'FunctionDeclaration' && n.id?.name && !n.generator && !n.declare && n.body) {
        handleFunction(n, n.id.name, n, parent, scope, 'decl');
        return false;
      }
      // const X = () => {} / function () {}
      if (n.type === 'VariableDeclarator' && n.id?.type === 'Identifier' && isFn(n.init) && !n.init.generator) {
        handleFunction(n.init, n.id.name, n, parent, scope, 'init');
        return false;
      }
      if (n.type === 'ClassDeclaration' && n.id?.name && !n.declare) {
        handleClass(n, parent, scope);
        return false;
      }
      // Inline effect/callback functions and JSX event handlers inside a component get their own frame,
      // so writes they make (and timers they schedule) keep the component and its mount epoch.
      if (n.type === 'CallExpression' && isFn(n.arguments?.[0]) && !n.arguments[0].generator) {
        const c = n.callee;
        const hook = c.type === 'Identifier' ? c.name : c.type === 'MemberExpression' && !c.computed ? c.property?.name : null;
        if (hook && HOOKS.has(hook) && scope.some((x) => x.component)) {
          handleInline(n.arguments[0], hook, scope);
          for (const a of n.arguments.slice(1)) visitBody(a, scope);
          return false;
        }
      }
      if (n.type === 'JSXAttribute' && /^on[A-Z]/.test(n.name?.name ?? '') && n.value?.type === 'JSXExpressionContainer' && isFn(n.value.expression) && scope.some((x) => x.component)) {
        handleInline(n.value.expression, n.name.name, scope);
        return false;
      }
      if (opts.wrapScheduling !== false && n.type === 'CallExpression') {
        const c = n.callee;
        const name = c.type === 'Identifier' ? c.name : c.type === 'MemberExpression' && !c.computed && ['window', 'globalThis', 'self'].includes(c.object?.name) ? c.property?.name : null;
        const arg = n.arguments?.[0];
        if (name && SCHEDULERS.has(name) && isFn(arg)) {
          s.appendLeft(arg.start, '__cxB(');
          s.appendRight(arg.end, ')');
          count++;
        }
      }
      return true;
    });
  };

  const handleFunction = (fnNode: Node, name: string, holder: Node, parent: Node, scope: Array<{ name: string; component: boolean }>, how: 'decl' | 'init') => {
    const outer = scope[scope.length - 1];
    const enclosingComp = [...scope].reverse().find((x) => x.component)?.name ?? null;
    const isComponent = isCapital(name) && containsJsx(fnNode) && !enclosingComp;
    const symbol = outer ? `${outer.name}.${name}` : name;
    const kind = isComponent ? 'component' : 'function';
    const line = fnNode.loc?.start.line ?? 0;
    const src = code.slice(fnNode.start, fnNode.end);
    const m = meta(symbol, line, isComponent ? null : enclosingComp, kind, src);
    if (how === 'init') {
      s.appendLeft(fnNode.start, '__cxW(');
      s.appendRight(fnNode.end, `, ${m})`);
    } else {
      // Reassign right after the declaration (export bindings are live, so exports see the wrapper).
      const after = parent && (parent.type === 'ExportNamedDeclaration' || parent.type === 'ExportDefaultDeclaration') ? parent.end : fnNode.end;
      s.appendRight(after, `\n${name} = __cxW(${name}, ${m});`);
    }
    count++;
    visitBody(fnNode.body, [...scope, { name: symbol, component: isComponent }]);
  };

  const handleInline = (fnNode: Node, label: string, scope: Array<{ name: string; component: boolean }>) => {
    const outer = scope[scope.length - 1];
    const enclosingComp = [...scope].reverse().find((x) => x.component)?.name ?? null;
    const symbol = outer ? `${outer.name}.${label}` : label;
    const m = meta(symbol, fnNode.loc?.start.line ?? 0, enclosingComp, 'function', code.slice(fnNode.start, fnNode.end));
    s.appendLeft(fnNode.start, '__cxW(');
    s.appendRight(fnNode.end, `, ${m})`);
    count++;
    visitBody(fnNode.body, [...scope, { name: symbol, component: false }]);
  };

  const handleClass = (cls: Node, parent: Node, scope: Array<{ name: string; component: boolean }>) => {
    const name = cls.id.name;
    const decos = (cls.decorators ?? []).map(decoratorName);
    const superName = cls.superClass?.property?.name ?? cls.superClass?.name;
    const isComponent = decos.includes('Component') || ['Component', 'PureComponent'].includes(superName);
    const metas: string[] = [];
    for (const member of cls.body.body) {
      if ((member.type === 'ClassMethod' || member.type === 'TSDeclareMethod') && member.kind === 'method' && !member.static && !member.generator && member.key?.type === 'Identifier' && member.body) {
        const mname = member.key.name;
        const symbol = `${name}.${mname}`;
        const kind = isComponent && mname === 'render' ? 'component' : 'method';
        metas.push(`${JSON.stringify(mname)}: ${meta(symbol, member.loc?.start.line ?? 0, isComponent ? name : null, kind, code.slice(member.start, member.end))}`);
        visitBody(member.body, [...scope, { name: symbol, component: false }, ...(isComponent ? [{ name, component: true }] : [])]);
      }
    }
    if (metas.length) {
      const after = parent && (parent.type === 'ExportNamedDeclaration' || parent.type === 'ExportDefaultDeclaration') ? parent.end : cls.end;
      s.appendRight(after, `\n__cxM(${name}, { ${metas.join(', ')} });`);
      count += metas.length;
    }
  };

  visitBody(ast.program, []);
  if (!count) return null;
  // Stamp format 1: `sv` (stamp format) and `pv` (plugin version) ride on the shared base object (no per-function
  // cost), and every instrumented module registers itself once, which seeds the runtime attribution registry.
  const base = JSON.stringify({ mfe: opts.mfe, ownerTeam: opts.ownerTeam, buildId: opts.buildId, sv: STAMP_FORMAT_VERSION, pv: PLUGIN_VERSION });
  const prelude =
    `const __cxBase = ${base};\n` +
    `try { ((globalThis as any).__CROSSHAIRS_STAMPS__ = (globalThis as any).__CROSSHAIRS_STAMPS__ || []).push(__cxBase); } catch (e) {}\n` +
    `const __cxW = (f${any}, m${any}) => { const w = (globalThis as any).__CROSSHAIRS_WRAP__; if (w) { try { return w(f, m); } catch (e) {} } try { Object.defineProperty(f, Symbol.for('crosshairs.fnMeta'), { value: m, configurable: true }); } catch (e) {} return f; };\n` +
    `const __cxM = (C${any}, ms${any}) => { try { const w = (globalThis as any).__CROSSHAIRS_WRAP_METHODS__; if (w) w(C, ms); } catch (e) {} };\n` +
    `const __cxB = (f${any}) => { const b = (globalThis as any).__CROSSHAIRS_BIND__; return b ? b(f) : f; };\n`;
  // Only ES modules get the import: one in a CommonJS file would turn it into an ES module and break module.exports.
  const esm = ast.program.body.some((n: Node) => /^(Import|Export)/.test(n.type));
  s.prepend((opts.manifestModule && esm ? `import ${JSON.stringify(opts.manifestModule)};\n` : '') + (isTs ? prelude : prelude.replace(/\(globalThis as any\)/g, 'globalThis')));
  return { code: s.toString(), map: s.generateMap({ hires: true, source: opts.relPath, includeContent: true }) };
}
