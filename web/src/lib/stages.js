import { GitMerge, Rocket } from 'lucide-react';

// How far an item's work has gone (Settings > Developer): merged into a base branch, then into production. The server
// works it out by commit (lib/stages.js); this is how it shows.

export const STAGES = {
  production: { icon: Rocket, text: 'text-ok', pill: 'bg-ok-soft text-ok', label: () => 'In production', verb: 'In production' },
  base: { icon: GitMerge, text: 'text-info', pill: 'bg-info/12 text-info', label: (s) => `Merged to ${s.branches[0]}${s.branches.length > 1 ? ` +${s.branches.length - 1}` : ''}`, verb: 'Merged' },
};

/** Whether any branches are tracked, so stages are worth asking for. */
export const tracksStages = (config) => !!(config?.baseBranches?.length || config?.productionBranches?.length);

/** The furthest stage an item's work has reached: ['production', info], ['base', info] or null. */
export const topStage = (s) => (s?.production ? ['production', s.production] : s?.base ? ['base', s.base] : null);

const bare = (b) => (b || '').replace(/^refs\/heads\//, '').toLowerCase();
/** Which stage a branch is, by name: 'production', 'base' or null. */
export function stageOf(branch, config) {
  const b = bare(branch);
  if (!b) return null;
  if ((config?.productionBranches || []).some((x) => bare(x) === b)) return 'production';
  if ((config?.baseBranches || []).some((x) => bare(x) === b)) return 'base';
  return null;
}
