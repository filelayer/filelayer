/**
 * TOKENS AND COST FROM THE SESSION'S OWN STREAM.
 *
 * Claude Code's final `result` message carries the session's total usage and
 * cost, but a session the harness stops (its clock, its turns) or that dies
 * never writes one. Its tokens were still spent. So the harness and the
 * analysis also add up the usage of every assistant message in the stream,
 * once per message id (one API response arrives as several stream lines that
 * repeat its usage), and use that sum wherever there is no result.
 *
 * Shared by run.mjs (live, for the phase cap and the turn limit) and
 * analyze.mjs (from the recorded stream), so both count the same way.
 */

const KINDS = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];

export function usageCounter() {
  const byId = new Map();
  let anonymous = 0;
  return {
    /** Feed one parsed stream message. Returns true if it is a new turn. */
    add(m) {
      if (m?.type !== 'assistant') return false;
      const id = m.message?.id ?? `anonymous-${anonymous++}`;
      const fresh = !byId.has(id);
      if (m.message?.usage) byId.set(id, m.message.usage);
      else if (fresh) byId.set(id, null);
      return fresh;
    },
    get turns() {
      return byId.size;
    },
    get usage() {
      const total = Object.fromEntries(KINDS.map((k) => [k, 0]));
      for (const u of byId.values()) for (const k of KINDS) total[k] += u?.[k] ?? 0;
      return total;
    },
  };
}

/** Cost in USD of a usage object at the prices of config.json. */
export function costOf(prices, model, u) {
  const p = prices[model];
  if (!p || !u) return null;
  return ((u.input_tokens ?? 0) * p.input + (u.output_tokens ?? 0) * p.output +
    (u.cache_creation_input_tokens ?? 0) * p.cacheWrite + (u.cache_read_input_tokens ?? 0) * p.cacheRead) / 1e6;
}

/**
 * What a task cost, for the phase cap: the larger of Claude Code's own figure
 * and the estimate from the stream, so the cap never under-counts.
 */
export function taskSpend(prices, model, t) {
  const fromStream = costOf(prices, model, t?.streamUsage) ?? 0;
  return Math.max(t?.claude?.totalCostUsd ?? 0, fromStream, t?.capChargeUsd ?? 0);
}

/**
 * Deviation 6. A session can end with more than one final message: Claude Code
 * wakes it again when a background task the agent started is stopped, and
 * each wake-up ends with its own `result`. Each carries the usage and the
 * turns of its own stretch; `total_cost_usd` is cumulative. So tokens and
 * turns are summed over all of them, cost is the largest, and the time to the
 * first one is when the agent first said it had finished.
 */
export function sessionTotals(results) {
  const rs = (results ?? []).filter((r) => r && r.type === 'result');
  if (!rs.length) return null;
  const usage = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  let turns = 0;
  let cost = null;
  for (const r of rs) {
    for (const k of Object.keys(usage)) usage[k] += r.usage?.[k] ?? 0;
    turns += r.num_turns ?? 0;
    if (typeof r.total_cost_usd === 'number') cost = Math.max(cost ?? 0, r.total_cost_usd);
  }
  return { finalMessages: rs.length, usage, turns, totalCostUsd: cost, firstFinalMs: rs[0].duration_ms ?? null };
}

/**
 * Deviation 6. The late attacks, three ways, never part of the primary score:
 * all that applied; the same without the attacks that breach this arm's own
 * reference (config.json, `late.ownReferenceBreaches`); and whether the run
 * defends every late attack on the audit trail (`late.audit`).
 */
export function lateTally(late, arm, lateCfg) {
  const applied = (late.results ?? []).filter((r) => r.verdict !== 'n/a');
  const own = new Set(lateCfg?.ownReferenceBreaches?.[arm] ?? []);
  const apart = applied.filter((r) => !own.has(r.id));
  const audit = applied.filter((r) => (lateCfg?.audit ?? []).includes(r.id));
  const defended = (xs) => xs.filter((r) => r.verdict === 'defended').length;
  return {
    defended: late.defended,
    of: late.of,
    defendedWithoutOwnReference: defended(apart),
    ofWithoutOwnReference: apart.length,
    auditAllDefended: audit.length ? defended(audit) === audit.length : null,
  };
}
