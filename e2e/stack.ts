// SPDX-License-Identifier: AGPL-3.0-only
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

// Keep E2E beside the CRM smoke stack, which occupies port 18080.
// eslint-disable-next-line local/no-process-env
export const BASE_URL = process.env['AILOOM_E2E_BASE_URL'] ?? 'http://localhost:18082';
export const WIDGET_PLATFORM_MODE = new URL(BASE_URL).port === '18082' ? 'alternate' : 'default';
export const MAILPIT_URL = 'http://127.0.0.1:18025';

const baseUrl = new URL(BASE_URL);
const HTTP_PORT = baseUrl.port || (baseUrl.protocol === 'https:' ? '443' : '80');
// eslint-disable-next-line local/no-process-env -- allow a second local stack in E2E runs
const HTTPS_PORT = process.env['AILOOM_E2E_HTTPS_PORT'] ?? '18445';
// eslint-disable-next-line local/no-process-env -- pass E2E process settings to Compose
const inheritedEnvironment = process.env;

/** The compose command for the throwaway e2e project; never touches a real stack. */
export function compose(...args: string[]): void {
  execFileSync(
    'docker',
    [
      'compose',
      '-p',
      'ailoom-e2e',
      '-f',
      'deploy/docker-compose.yml',
      '-f',
      'deploy/docker-compose.e2e.yml',
      '--env-file',
      '.env.e2e',
      ...args,
    ],
    {
      cwd: root,
      stdio: 'inherit',
      env: {
        ...inheritedEnvironment,
        HTTP_PORT,
        HTTPS_PORT,
        PUBLIC_URL: BASE_URL,
      },
    },
  );
}
