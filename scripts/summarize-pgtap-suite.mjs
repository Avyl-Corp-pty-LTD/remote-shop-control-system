import { readFile } from 'node:fs/promises';

const assertionLine = /^[\t ]*(ok|not ok)[\t ]+(\d+)\b/gm;
const planLine = /^[\t ]*1\.\.(\d+)[\t ]*$/gm;

export function parsePgtapOutput(text) {
  const numberedResults = [...text.matchAll(assertionLine)].map((match) => ({
    result: match[1],
    number: Number(match[2]),
  }));
  const failures = [...text.matchAll(/^[\t ]*not ok\b/gm)].length;
  const numberedFailures = numberedResults.filter(({ result }) => result === 'not ok').length;
  const malformedFailures = failures - numberedFailures;
  const assertions = numberedResults.length + malformedFailures;
  const plans = [...text.matchAll(planLine)].map((match) => Number(match[1]));
  const passed = assertions - failures;
  const issues = [];

  if (plans.length !== 1) {
    issues.push(
      plans.length === 0
        ? 'TAP plan is missing'
        : `TAP has ${plans.length} plans; expected exactly one`,
    );
  }
  const plannedAssertions = plans.length === 1 ? plans[0] : null;
  if (plannedAssertions !== null && assertions !== plannedAssertions) {
    issues.push(
      `TAP plan declares ${plannedAssertions} assertions but log contains ${assertions} assertion results`,
    );
  }
  const expectedNumbers = numberedResults.map((_, index) => index + 1);
  if (malformedFailures > 0) {
    issues.push('TAP assertion result number is missing');
  }
  if (numberedResults.some(({ number }, index) => number !== expectedNumbers[index])) {
    issues.push('TAP assertion numbers are missing, duplicated, or out of order');
  }
  if (failures > 0)
    issues.push(`TAP contains ${failures} not ok assertion${failures === 1 ? '' : 's'}`);

  return { plannedAssertions, assertions, passed, failures, issues };
}

export async function summarizePgtapSuite({ suite, logPath, exitCode }) {
  const result = {
    suite,
    status: 'FAIL',
    exitCode,
    plannedAssertions: null,
    assertions: 0,
    passed: 0,
    failures: 0,
    issues: [],
  };

  if (!suite) result.issues.push('suite name is missing');
  if (!logPath) result.issues.push('log path is missing');
  if (!Number.isInteger(exitCode)) result.issues.push('process exit code is missing or invalid');
  else if (exitCode !== 0) result.issues.push(`process exit code ${exitCode}`);

  if (logPath) {
    let text;
    try {
      text = await readFile(logPath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') result.issues.push(`log file is missing: ${logPath}`);
      else result.issues.push(`log file could not be read: ${logPath}: ${error.message}`);
    }
    if (text !== undefined) {
      const parsed = parsePgtapOutput(text);
      Object.assign(result, {
        plannedAssertions: parsed.plannedAssertions,
        assertions: parsed.assertions,
        passed: parsed.passed,
        failures: parsed.failures,
      });
      result.issues.push(...parsed.issues);
    }
  }

  if (result.issues.length === 0 && result.plannedAssertions === result.assertions)
    result.status = 'PASS';
  return result;
}

if (import.meta.main) {
  const [suite, logPath, exitText] = process.argv.slice(2);
  const exitCode = exitText === undefined ? Number.NaN : Number(exitText);
  const result = await summarizePgtapSuite({ suite, logPath, exitCode });
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== 'PASS') process.exitCode = 1;
}
