import { spawn } from 'node:child_process';
import {
  redactProvisioningOutput,
  sanitizeProvisioningFailure,
} from './internal-disposable-provisioning-contract.mjs';

export function runBoundedProcess(
  command,
  args,
  { cwd, env, timeoutMs = 120_000, onStdout, onStderr } = {},
) {
  return new Promise((accept, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    const outputLimitBytes = 16 * 1024 * 1024;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let outputTruncated = false;
    let timedOut = false;
    const startedAt = Date.now();
    const terminate = () => {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        // The child may have already exited.
      }
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    const forceTimeout = setTimeout(() => {
      if (!timedOut) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // The child may have already exited.
      }
    }, timeoutMs + 5_000);
    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes <= outputLimitBytes) stdout.push(chunk);
      else if (!outputTruncated) {
        outputTruncated = true;
        terminate();
      }
      onStdout?.(chunk.toString('utf8'));
    });
    child.stderr.on('data', (chunk) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= outputLimitBytes) stderr.push(chunk);
      else if (!outputTruncated) {
        outputTruncated = true;
        terminate();
      }
      onStderr?.(chunk.toString('utf8'));
    });
    child.once('error', (cause) => {
      clearTimeout(timeout);
      clearTimeout(forceTimeout);
      reject(cause);
    });
    child.once('close', (status, signal) => {
      clearTimeout(timeout);
      clearTimeout(forceTimeout);
      const output = Buffer.concat(stdout).toString('utf8');
      if (status === 0) return accept(output.trim());
      const safeStdout = redactProvisioningOutput(output);
      const safeStderr = redactProvisioningOutput(Buffer.concat(stderr).toString('utf8'));
      const safeArgs = redactProvisioningOutput(args.join(' '));
      const error = new Error(
        `${command} ${safeArgs} ${timedOut ? `timed out after ${timeoutMs}ms` : `failed (${status ?? signal ?? 'signal'})`}. ${sanitizeProvisioningFailure(`${safeStdout}\n${safeStderr}`)}`,
      );
      error.subprocess = {
        command,
        args: safeArgs,
        exitCode: status,
        signal,
        timedOut,
        elapsedMs: Date.now() - startedAt,
        stdout: safeStdout,
        stderr: safeStderr,
        outputTruncated,
      };
      reject(error);
    });
  });
}
