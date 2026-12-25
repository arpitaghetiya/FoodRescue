import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { extractSmartListingDraft, SmartListingError } from '../src/utils/smartListing.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

interface EvalCase {
  id: number;
  lang: string;
  sentence: string;
  expected: {
    title: string | null;
    category: string | null;
    quantity: string | null;
    preparationTime: string | null;
    deadline: string | null;
  };
}

interface EvalFile {
  referenceNowIsoUtc: string;
  referenceNowIst: string;
  cases: EvalCase[];
}

type FieldKey = keyof EvalCase['expected'];
const FIELDS: FieldKey[] = ['title', 'category', 'quantity', 'preparationTime', 'deadline'];

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchTextField(expected: string | null, actual: string | null): { exact: boolean; tokenOk: boolean } {
  if (expected === null || actual === null) {
    const bothNull = expected === null && actual === null;
    return { exact: bothNull, tokenOk: bothNull };
  }
  const expNorm = normalizeText(expected);
  const actNorm = normalizeText(actual);
  if (expNorm === actNorm) return { exact: true, tokenOk: true };

  // Transparent token-overlap check (never mutates expected answers)
  const stop = new Set(['and', 'of', 'with', 'in', 'the', 'a', 'an']);
  const expTokens = expNorm.split(' ').filter((t) => t.length > 0 && !stop.has(t));
  const actTokens = new Set(actNorm.split(' '));
  const hits = expTokens.filter((t) => actTokens.has(t) || actNorm.includes(t)).length;
  const tokenOk = expTokens.length > 0 && hits / expTokens.length >= 0.75;
  return { exact: false, tokenOk };
}

function matchQuantity(expected: string | null, actual: string | null): { exact: boolean; tokenOk: boolean } {
  if (expected === null || actual === null) {
    const bothNull = expected === null && actual === null;
    return { exact: bothNull, tokenOk: bothNull };
  }
  const expNorm = normalizeText(expected);
  const actNorm = normalizeText(actual);
  if (expNorm === actNorm) return { exact: true, tokenOk: true };

  const expNums = expNorm.match(/\d+/g) || [];
  const actNums = actNorm.match(/\d+/g) || [];
  const numsMatch =
    expNums.length > 0 &&
    expNums.length === actNums.length &&
    expNums.every((n, i) => actNums[i] === n);
  return { exact: false, tokenOk: numsMatch };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  const model = (process.env.GEMINI_MODEL || '').trim();
  if (!apiKey || !model) {
    console.error('ABORT: Set GEMINI_API_KEY and GEMINI_MODEL in the environment before running.');
    process.exit(1);
  }

  const evalPath = path.resolve(__dirname, 'smart-listing-eval-cases.json');
  const evalData = JSON.parse(fs.readFileSync(evalPath, 'utf8')) as EvalFile;
  const referenceNow = new Date(evalData.referenceNowIsoUtc);
  const delayMs = Number(process.env.EVAL_DELAY_MS || '4500');

  console.log(`Evaluating ${evalData.cases.length} cases | model=${model} | refIST=${evalData.referenceNowIst} | delay=${delayMs}ms`);

  const stats: Record<FieldKey, { exact: number; flexible: number; total: number }> = {
    title: { exact: 0, flexible: 0, total: 0 },
    category: { exact: 0, flexible: 0, total: 0 },
    quantity: { exact: 0, flexible: 0, total: 0 },
    preparationTime: { exact: 0, flexible: 0, total: 0 },
    deadline: { exact: 0, flexible: 0, total: 0 },
  };

  let completed = 0;
  let stoppedForQuota = false;

  for (let i = 0; i < evalData.cases.length; i++) {
    const c = evalData.cases[i];
    let result;
    try {
      result = await extractSmartListingDraft(c.sentence, {
        referenceNow,
        apiKey,
        model,
        timeoutMs: 15000,
      });
    } catch (err) {
      if (err instanceof SmartListingError && (err.statusCode === 429 || err.isDailyQuota)) {
        console.error(`STOPPED at case #${c.id}: HTTP 429 (${err.isDailyQuota ? 'daily quota/free limit reached' : 'rate limited'}). Not retrying.`);
        stoppedForQuota = true;
        break;
      }
      console.error(`CASE #${c.id} ERROR: ${err instanceof Error ? err.message : 'Unknown error'}`);
      for (const f of FIELDS) stats[f].total += 1;
      completed += 1;
      if (i < evalData.cases.length - 1) await sleep(delayMs);
      continue;
    }

    completed += 1;
    const misses: string[] = [];
    for (const f of FIELDS) {
      stats[f].total += 1;
      const exp = c.expected[f];
      const act = result.draft[f];
      let exact = false;
      let flexible = false;

      if (f === 'title') {
        const m = matchTextField(exp, act);
        exact = m.exact;
        flexible = m.tokenOk;
      } else if (f === 'quantity') {
        const m = matchQuantity(exp, act);
        exact = m.exact;
        flexible = m.tokenOk;
      } else {
        exact = exp === act;
        flexible = exact;
      }

      if (exact) stats[f].exact += 1;
      if (flexible) stats[f].flexible += 1;
      if (!flexible) {
        misses.push(`${f}: exp=${JSON.stringify(exp)} got=${JSON.stringify(act)}`);
      }
    }

    console.log(
      `#${String(c.id).padStart(2, '0')} [${c.lang}] ${misses.length === 0 ? 'OK' : 'MISS -> ' + misses.join(' | ')}`
    );

    if (i < evalData.cases.length - 1) {
      await sleep(delayMs);
    }
  }

  console.log('\n=== FIELD ACCURACY SUMMARY ===');
  console.log(`Completed: ${completed}/${evalData.cases.length}${stoppedForQuota ? ' (stopped early due to free quota limit)' : ''}`);
  let totalExact = 0;
  let totalFlex = 0;
  let totalFields = 0;

  for (const f of FIELDS) {
    const s = stats[f];
    const exactPct = s.total ? ((s.exact / s.total) * 100).toFixed(1) : '0.0';
    const flexPct = s.total ? ((s.flexible / s.total) * 100).toFixed(1) : '0.0';
    totalExact += s.exact;
    totalFlex += s.flexible;
    totalFields += s.total;
    if (f === 'title' || f === 'quantity') {
      console.log(`${f.padEnd(16)} exact=${s.exact}/${s.total} (${exactPct}%) | flex=${s.flexible}/${s.total} (${flexPct}%)`);
    } else {
      console.log(`${f.padEnd(16)} exact=${s.exact}/${s.total} (${exactPct}%)`);
    }
  }

  if (totalFields > 0) {
    console.log(`OVERALL          exact=${totalExact}/${totalFields} (${((totalExact / totalFields) * 100).toFixed(1)}%) | flex=${totalFlex}/${totalFields} (${((totalFlex / totalFields) * 100).toFixed(1)}%)`);
  }

  if (stoppedForQuota) process.exitCode = 2;
}

main().catch((err) => {
  console.error('Eval failed:', err instanceof Error ? err.message : 'Unknown error');
  process.exit(1);
});
