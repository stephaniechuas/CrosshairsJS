import { sha1Hex } from './sha1.js';
import type { CardTier, Env } from './types.js';

/**
 * Policy registry: the rule catalog (card types), their severity, the mode each rule runs in per
 * environment, and who a violation escalates to. Modes never block anything:
 *   observe - recorded in artifacts only (no console, not in `crosshairs report` by default);
 *   warn    - recorded, and surfaced to the violating MFE's developers (one console.warn per fingerprint);
 *   report  - recorded, surfaced, and listed in `crosshairs report` as a durable, deduplicated ticket row.
 * There is no enforce/block mode by design.
 */
export type PolicyMode = 'observe' | 'warn' | 'report';
export type RuleId =
  | 'undeclared-read' | 'undeclared-write' | 'cross-mfe-clobber' | 'zombie-write' | 'css-var-collision' | 'css-class-collision'
  | 'css-selector-bleed' | 'event-cycle' | 'event-depth-exceeded' | 'secret-write' | 'causal-chain' | 'unstamped-remote' | 'dormant-grant'
  | 'retained-handle' | 'global-delete' | 'esm-singleton-bleed' | 'esm-singleton-not-reset' | 'layout-portal-escape' | 'layout-zindex-budget';

export interface RuleDefinition {
  id: RuleId;
  card: CardTier;
  title: string;
  /** Mode per environment. Keys are runtime envs plus the named egress profiles. */
  modes: Partial<Record<Env | 'uat', PolicyMode>>;
  /** Who a ticket is addressed to: the writer's team (default) or the platform team. */
  escalation: 'writer-team' | 'platform';
}

export interface PolicyOverride { card?: CardTier; modes?: Partial<Record<Env | 'uat', PolicyMode>>; escalation?: RuleDefinition['escalation'] }
export interface PolicyConfig { name?: string; rules?: Partial<Record<RuleId, PolicyOverride>>; platformTeam?: string }

const R = (id: RuleId, card: CardTier, title: string, dev: PolicyMode, sit: PolicyMode, escalation: RuleDefinition['escalation'] = 'writer-team'): RuleDefinition =>
  ({ id, card, title, modes: { dev, sit, uat: sit }, escalation });

/** Built-in catalog. Info cards are observed in dev; everything is reported in SIT. */
export const RULE_CATALOG: readonly RuleDefinition[] = [
  R('undeclared-read', 'info', 'Reads a resource its manifest does not declare', 'observe', 'report'),
  R('undeclared-write', 'yellow', 'Writes outside its approved namespace', 'warn', 'report'),
  R('cross-mfe-clobber', 'yellow', 'Overwrites a sub-key last written by another MFE', 'warn', 'report'),
  R('zombie-write', 'yellow', 'Writes after its component unmounted', 'warn', 'report'),
  R('css-var-collision', 'yellow', 'Redefines another MFE\'s CSS custom property on :root', 'warn', 'report'),
  R('css-class-collision', 'yellow', 'Restyles a class another MFE already styles', 'warn', 'report'),
  R('css-selector-bleed', 'yellow', 'Adds an unscoped selector that can style other MFEs', 'warn', 'report'),
  R('event-cycle', 'yellow', 'Re-dispatches a CustomEvent from its own handler chain', 'warn', 'report'),
  R('event-depth-exceeded', 'yellow', 'CustomEvent chain deeper than the configured limit', 'warn', 'report'),
  R('secret-write', 'red', 'Writes a credential into shared storage or window', 'report', 'report'),
  R('causal-chain', 'red', 'A flagged cross-MFE write precedes (correlated) or caused (confirmed) a crash', 'report', 'report'),
  R('dormant-grant', 'info', 'Uses a host grant for a window global its manifest no longer declares', 'observe', 'report'),
  R('unstamped-remote', 'yellow', 'Remote loaded without build-plugin stamps (compliance)', 'warn', 'report', 'platform'),
  R('retained-handle', 'yellow', 'Leaves a listener, timer, observer or subscription alive after unmount', 'report', 'report'),
  R('global-delete', 'info', 'Deletes a window global without an approved declaration', 'report', 'report'),
  R('esm-singleton-bleed', 'yellow', 'Keeps module singleton state across a route change', 'report', 'report'),
  R('esm-singleton-not-reset', 'yellow', 'Does not reset module singleton state after unmount', 'report', 'report'),
  R('layout-portal-escape', 'yellow', 'Renders a portal outside declared portal roots', 'report', 'report'),
  R('layout-zindex-budget', 'yellow', 'Sets a z-index above the layout budget', 'report', 'report'),
];

export class PolicyRegistry {
  readonly version = 1;
  private rules = new Map<RuleId, RuleDefinition>();
  name = 'builtin';
  platformTeam = 'team-platform';
  constructor(cfg: PolicyConfig = {}) {
    for (const r of RULE_CATALOG) this.rules.set(r.id, { ...r, modes: { ...r.modes } });
    this.configure(cfg);
  }
  /** Overrides are validated: unknown rules, cards and modes are ignored (an untrusted config can't break recording). */
  configure(cfg: PolicyConfig = {}): string[] {
    const ignored: string[] = [];
    if (typeof cfg.name === 'string') this.name = cfg.name.slice(0, 40);
    if (typeof cfg.platformTeam === 'string') this.platformTeam = cfg.platformTeam.slice(0, 60);
    for (const [id, o] of Object.entries(cfg.rules ?? {})) {
      const r = this.rules.get(id as RuleId);
      if (!r || !o) { ignored.push(`unknown rule ${id}`); continue; }
      if (o.card && ['info', 'yellow', 'red'].includes(o.card)) r.card = o.card;
      for (const [env, m] of Object.entries(o.modes ?? {})) {
        if (['observe', 'warn', 'report'].includes(m as string) && ['dev', 'sit', 'uat'].includes(env)) (r.modes as Record<string, PolicyMode>)[env] = m as PolicyMode;
        else ignored.push(`${id}: bad mode ${env}=${String(m)}`);
      }
      if (o.escalation === 'platform' || o.escalation === 'writer-team') r.escalation = o.escalation;
    }
    return ignored;
  }
  get(id: string): RuleDefinition | undefined { return this.rules.get(id as RuleId); }
  mode(id: string, env: Env | 'uat'): PolicyMode { return this.rules.get(id as RuleId)?.modes[env] ?? 'report'; }
  card(id: string, fallback: CardTier): CardTier { return this.rules.get(id as RuleId)?.card ?? fallback; }
  escalationOwner(id: string, writerTeam: string | null): string | null {
    const r = this.rules.get(id as RuleId);
    return r?.escalation === 'platform' ? this.platformTeam : writerTeam;
  }
  summary() {
    return {
      version: this.version, name: this.name, platformTeam: this.platformTeam,
      rules: [...this.rules.values()].map((r) => ({ id: r.id, card: r.card, modes: { ...r.modes }, escalation: r.escalation })),
    };
  }
}

/**
 * Deterministic violation fingerprint: rule + resource + writer MFE + sub-key. The same finding in another
 * session, tab or build produces the same fingerprint, so it dedupes into one ticket. Writer is the MFE,
 * not the function, so moving code inside an MFE doesn't open a new ticket.
 */
export function fingerprint(parts: { rule: string; resource: string; writer: string | null; subKey?: string | null }): string {
  const sk = parts.subKey && parts.subKey !== '$' ? parts.subKey : '';
  return 'fp-' + sha1Hex(`${parts.rule}|${parts.resource}|${parts.writer ?? '?'}|${sk}`).slice(0, 12);
}

/**
 * Fingerprint for an incident: its causality status, causal record, error name and victim when there is a record
 * (so the same clobber crashing the same victim dedupes), otherwise the error's name, message shape (digits
 * stripped) and location.
 */
export function incidentFingerprint(inc: { causalityStatus?: string; causalRecord?: { resource: string; writer: { mfe: string | null; rule: string; subKey?: string }; victim?: { mfe: string | null } } | null; error: { name: string; message: string; mfe: string | null; offendingSymbol: string | null } }): string {
  const r = inc.causalRecord;
  // Same writer, same contract, same kind of crash in the same victim = one ticket, however many sessions hit it.
  if (r) return fingerprint({ rule: `incident:${inc.causalityStatus ?? '?'}:${r.writer.rule}:${inc.error.name}@${r.victim?.mfe ?? inc.error.mfe ?? '?'}`, resource: r.resource, writer: r.writer.mfe, subKey: r.writer.subKey ?? null });
  const msg = String(inc.error.message).replace(/\d+/g, '#').slice(0, 80);
  return 'fp-' + sha1Hex(`error|${inc.error.name}|${msg}|${inc.error.mfe ?? '?'}|${inc.error.offendingSymbol ?? '?'}`).slice(0, 12);
}
