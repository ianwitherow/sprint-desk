import { CircleCheck, Flag, FlaskConical, GitBranch, GitMerge, Layers, Package, Rocket, Star, Tag, Target, Zap } from 'lucide-react';

// How far an item's work has gone: the path to production's steps in Settings > Shipping, first to last (develop, then
// production, say), each the branches work is merged into and the environments it's deployed to. They're kept as
// `stages`. The server works merges out by commit (lib/stages.js); this is how steps show, and the matching Settings
// previews with.

export const STAGE_ICONS = { GitMerge, GitBranch, Layers, Rocket, Flag, Tag, Star, Target, CircleCheck, Zap, FlaskConical, Package };
export const STAGE_COLORS = ['purple', 'blue', 'teal', 'green', 'yellow', 'amber', 'orange', 'red', 'grey'];

const EMPTY = { stages: [], repos: [], moves: [] };
/** Settings > Shipping, as stored (lib/config.js cleanShipping). */
export const shippingOf = (config) => config?.shipping || EMPTY;

/** Whether any branches are tracked, so merges are worth asking for. */
export const tracksStages = (config) => shippingOf(config).stages.some((s) => s.branches?.some((b) => b.pattern));
/** Whether any environment is on the path, so deployments are. */
export const tracksEnvs = (config) => shippingOf(config).stages.some((s) => s.environments?.length);
/** The step an environment is in, by its name, or null. */
export const stepOfEnv = (config, env) => shippingOf(config).stages.find((s) => (s.environments || []).some((e) => e.toLowerCase() === String(env || '').toLowerCase())) || null;

/** A stage's (or an environment's) icon and colors: text in `color`, pills on `soft`. */
export function lookOf(x) {
  const color = `var(--stage-${STAGE_COLORS.includes(x?.color) ? x.color : 'grey'})`;
  return { Icon: STAGE_ICONS[x?.icon] || GitBranch, color, soft: `color-mix(in srgb, ${color} 13%, transparent)` };
}

// Before Shipping there were two stages, 'base' and 'production'; events from then carry no label.
const LEGACY = {
  base: { id: 'base', label: 'Merged', color: 'blue', icon: 'GitMerge', showBranch: true },
  production: { id: 'production', label: 'Production', color: 'green', icon: 'Rocket' },
};

/** The stage with this id; one since removed reads as the event that names it (`label`), or as it was. */
export function stageById(config, id, label) {
  return shippingOf(config).stages.find((s) => s.id === id) || (label ? { id, label, color: 'grey', icon: 'GitBranch' } : LEGACY[id] || { id, label: 'A tracked branch', color: 'grey', icon: 'GitBranch' });
}

/** The furthest stage an item's work has reached, by Settings' order: [stage, info] or null. `s`: its stages (useStages). */
export function topStage(s, config) {
  if (!s) return null;
  const order = shippingOf(config).stages;
  for (let i = order.length - 1; i >= 0; i--) if (s[order[i].id]) return [order[i], s[order[i].id]];
  const k = Object.keys(s)[0];
  return k ? [stageById(config, k), s[k]] : null;
}

/** What a stage reads as on an item: its label, with the branch when it's set to show it ("Feature base · Checkout_Base"). */
export function stageText(stage, info) {
  const b = info?.branches || [];
  return stage.showBranch && b.length ? `${stage.label} · ${b[0]}${b.length > 1 ? ` +${b.length - 1}` : ''}` : stage.label;
}

/** Whether a branch name fits a pattern: the name itself, or with * for any text. Case doesn't matter. (As lib/stages.js.) */
export function branchMatches(pattern, name) {
  if (!pattern || !name) return false;
  if (!pattern.includes('*')) return pattern.toLowerCase() === name.toLowerCase();
  return new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i').test(name);
}

/** A stage's own entries for a repo (none: it uses every repo's). An empty pattern among them: not tracked there. */
export const ownFor = (stage, repo) => (stage.branches || []).filter((b) => b.repo && b.repo.toLowerCase() === String(repo).toLowerCase());

/** The patterns a stage follows in a repo: the repo's own for it, if any, else every repo's. (As lib/stages.js.) */
export function patternsFor(stage, repo) {
  const own = ownFor(stage, repo);
  return (own.length ? own : (stage.branches || []).filter((b) => !b.repo)).map((b) => b.pattern).filter(Boolean);
}

/** The stage a branch marks, by name (in `repo` when known, else in any): the furthest that matches, or null. */
export function stageOf(branch, config, repo) {
  const b = (branch || '').replace(/^refs\/heads\//, '');
  if (!b) return null;
  const order = shippingOf(config).stages;
  for (let i = order.length - 1; i >= 0; i--) {
    const pats = repo ? patternsFor(order[i], repo) : (order[i].branches || []).map((x) => x.pattern).filter(Boolean);
    if (pats.some((p) => branchMatches(p, b))) return order[i];
  }
  return null;
}

// Environments' looks, by name, until they're in a step.
const ENV_LOOKS = [
  [/^dev/i, 'blue', 'Zap'],
  [/^(qa|test)/i, 'teal', 'FlaskConical'],
  [/^stag/i, 'teal', 'FlaskConical'],
  [/^uat/i, 'amber', 'Target'],
  [/prod$/i, 'green', 'Rocket'],
];
/** An environment as it shows: its step's label and look once it's in one (with `step`, its id), else by its name. */
export function envLook(config, env) {
  const step = stepOfEnv(config, env);
  if (step) return { label: step.label, color: step.color, icon: step.icon, step: step.id };
  const hit = ENV_LOOKS.find(([re]) => re.test(env));
  return { label: env, color: hit?.[1] || 'grey', icon: hit?.[2] || 'Package', step: null };
}
