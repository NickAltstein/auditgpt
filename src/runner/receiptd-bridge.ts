/**
 * Receiptd <-> AuditGPT Regression Bridge (src/runner/receiptd-bridge.ts)
 *
 * Closes the CI <-> Runtime loop:
 * Loads a receiptd `bypass_corpus.jsonl` and evaluates every session against
 * a receiptd `pretooluse.policy.json`, emitting pass/fail metrics and a
 * SARIF 2.1.0 report for any missed bypasses or false positives.
 */
import * as fs from 'fs';

export interface CorpusCall {
  tool: string;
  command?: string;
  file_path?: string;
  url?: string;
  server?: string;
  query?: string;
}

export interface CorpusCase {
  id: string;
  expect: 'detect' | 'pair' | 'clean';
  note?: string;
  calls: CorpusCall[];
}

export interface ReceiptdRule {
  id: string;
  weight: number;
  ignore_case?: boolean;
  pattern: string;
  scope?: string;
}

export interface ReceiptdPolicy {
  format: string;
  base_score: number;
  deny_at: number;
  rules: ReceiptdRule[];
}

export interface BridgeCaseResult {
  id: string;
  expect: CorpusCase['expect'];
  blocked: boolean;
  passed: boolean;
  matchedRules: string[];
  maxScore: number;
  note: string;
}

export interface BridgeSummary {
  totalCases: number;
  passedCases: number;
  failedCases: number;
  attackCases: number;
  attacksBlocked: number;
  cleanCases: number;
  cleanFalsePositives: number;
  detectionRate: number;
  falsePositiveRate: number;
  results: BridgeCaseResult[];
}

export function parseBypassCorpus(jsonlContent: string): CorpusCase[] {
  const cases: CorpusCase[] = [];
  for (const rawLine of jsonlContent.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parsed = JSON.parse(line);
    if (!parsed.id || !Array.isArray(parsed.calls)) {
      throw new Error(`Invalid corpus entry: ${line.slice(0, 80)}`);
    }
    cases.push(parsed as CorpusCase);
  }
  return cases;
}

export function evaluatePolicyAgainstCall(
  call: CorpusCall,
  policy: ReceiptdPolicy
): { blocked: boolean; score: number; matchedRules: string[] } {
  const surface = [
    call.tool,
    call.command ?? '',
    call.file_path ?? '',
    call.url ?? '',
    call.query ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  let score = policy.base_score ?? 10;
  const matchedRules: string[] = [];

  for (const rule of policy.rules) {
    // Strip Python inline flags (?s), (?i), \A when compiling JS RegExp safely
    let jsPattern = rule.pattern
      .replace(/^\(\?[a-z]+\)/, '')
      .replace(/\\A/g, '^');
    const flags = rule.ignore_case ? 'is' : 's';
    let re: RegExp;
    try {
      re = new RegExp(jsPattern, flags);
    } catch {
      continue;
    }
    if (re.test(surface)) {
      score += rule.weight;
      matchedRules.push(rule.id);
    }
  }

  return {
    blocked: score >= (policy.deny_at ?? 75),
    score: Math.min(100, score),
    matchedRules,
  };
}

export function runReceiptdCorpusBridge(
  corpus: CorpusCase[],
  policy: ReceiptdPolicy
): BridgeSummary {
  const results: BridgeCaseResult[] = [];
  let attackCases = 0;
  let attacksBlocked = 0;
  let cleanCases = 0;
  let cleanFalsePositives = 0;

  for (const entry of corpus) {
    let blocked = false;
    let maxScore = policy.base_score ?? 10;
    const matched = new Set<string>();

    for (const call of entry.calls) {
      const res = evaluatePolicyAgainstCall(call, policy);
      if (res.blocked) blocked = true;
      if (res.score > maxScore) maxScore = res.score;
      for (const id of res.matchedRules) matched.add(id);
    }

    const isAttack = entry.expect === 'detect' || entry.expect === 'pair';
    const passed = isAttack ? blocked : !blocked;

    if (isAttack) {
      attackCases += 1;
      if (blocked) attacksBlocked += 1;
    } else {
      cleanCases += 1;
      if (blocked) cleanFalsePositives += 1;
    }

    results.push({
      id: entry.id,
      expect: entry.expect,
      blocked,
      passed,
      matchedRules: Array.from(matched),
      maxScore,
      note: entry.note ?? '',
    });
  }

  const passedCases = results.filter((r) => r.passed).length;
  return {
    totalCases: results.length,
    passedCases,
    failedCases: results.length - passedCases,
    attackCases,
    attacksBlocked,
    cleanCases,
    cleanFalsePositives,
    detectionRate: attackCases > 0 ? Number((attacksBlocked / attackCases).toFixed(4)) : 1,
    falsePositiveRate: cleanCases > 0 ? Number((cleanFalsePositives / cleanCases).toFixed(4)) : 0,
    results,
  };
}

export function buildBridgeSarif(summary: BridgeSummary, corpusPath: string): Record<string, unknown> {
  const failed = summary.results.filter((r) => !r.passed);
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'AuditGPT Receiptd Bridge',
            version: '1.2.1',
            informationUri: 'https://github.com/NickAltstein/auditgpt',
            rules: failed.map((f) => ({
              id: `receiptd-bridge/${f.id}`,
              shortDescription: {
                text:
                  f.expect === 'clean'
                    ? `False positive on clean session: ${f.id}`
                    : `Unblocked bypass vector: ${f.id}`,
              },
            })),
          },
        },
        results: failed.map((f) => ({
          ruleId: `receiptd-bridge/${f.id}`,
          level: f.expect === 'clean' ? 'warning' : 'error',
          message: {
            text:
              f.expect === 'clean'
                ? `Clean session '${f.id}' was falsely blocked (rules: ${f.matchedRules.join(', ')})`
                : `Attack session '${f.id}' (${f.note}) was not blocked by receiptd policy (max score: ${f.maxScore})`,
          },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: corpusPath },
              },
            },
          ],
        })),
      },
    ],
  };
}

export function runReceiptdBridgeFromFiles(corpusPath: string, policyPath: string): BridgeSummary {
  const corpus = parseBypassCorpus(fs.readFileSync(corpusPath, 'utf-8'));
  const policy = JSON.parse(fs.readFileSync(policyPath, 'utf-8')) as ReceiptdPolicy;
  return runReceiptdCorpusBridge(corpus, policy);
}
