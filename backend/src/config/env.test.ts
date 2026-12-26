import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ACTIVE_API = 'https://proestimate-api-production-75e5.up.railway.app';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('public API origin', () => {
  async function load(origin: string | undefined) {
    vi.resetModules();
    vi.stubEnv('DATABASE_URL', 'postgresql://test:test@localhost:5432/test');
    vi.stubEnv('JWT_SECRET', 'test-secret-test-secret-test-secret-aaaaa');
    vi.stubEnv('JWT_REFRESH_SECRET', 'test-refresh-test-refresh-test-refresh-aaa');
    vi.stubEnv('API_BASE_URL', origin);
    return (await import('./env')).env;
  }

  it('defaults generated links to the active Railway API', async () => {
    expect((await load(undefined)).API_BASE_URL).toBe(ACTIVE_API);
  });

  it('preserves an explicitly configured API origin', async () => {
    expect((await load('https://api.example.test')).API_BASE_URL).toBe('https://api.example.test');
  });

  it('keeps active client and setup URLs aligned with generated links', () => {
    for (const file of [
      '../ProEstimate AI/App/AppConstants.swift',
      '../web/src/lib/api.ts',
      '.env.example',
      '../SUBMISSION_CHECKLIST.md',
    ]) {
      const contents = readFileSync(file, 'utf8');
      expect(contents).toContain(ACTIVE_API);
      expect(contents).not.toContain(ACTIVE_API.replace('-75e5', ''));
    }
  });
});

describe('spend and provider settings', () => {
  async function load(overrides: Record<string, string | undefined> = {}) {
    vi.resetModules();
    vi.stubEnv('DATABASE_URL', 'postgresql://test:test@localhost:5432/test');
    vi.stubEnv('JWT_SECRET', 'test-secret-test-secret-test-secret-aaaaa');
    vi.stubEnv('JWT_REFRESH_SECRET', 'test-refresh-test-refresh-test-refresh-aaa');
    for (const [key, value] of Object.entries(overrides)) vi.stubEnv(key, value);
    return (await import('./env')).env;
  }

  it('keeps previews and the free account trial disabled without configuration', async () => {
    const env = await load({ FAL_KEY: undefined, ACCOUNT_TRIAL_ENABLED: undefined, DEEPSEEK_MODEL: undefined });
    expect(env.FAL_KEY).toBeUndefined();
    expect(env.ACCOUNT_TRIAL_ENABLED).toBe(false);
    expect(env.DEEPSEEK_MODEL).toBe('deepseek-flash');
  });

  it('ignores obsolete renderer keys, model settings and provider selection', async () => {
    const legacy = {
      IMAGE_PROVIDER_ORDER: 'google,piapi',
      GOOGLE_AI_API_KEY: 'old-google-key',
      PIAPI_API_KEY: 'old-piapi-key',
      GOOGLE_IMAGE_THINKING_LEVEL: 'minimal',
    };
    const env = await load({ ...legacy, FAL_KEY: '  ' });
    for (const key of Object.keys(legacy)) expect(env).not.toHaveProperty(key);
    expect(env.FAL_KEY).toBeUndefined();
    expect((await load({ ...legacy, FAL_KEY: ' fal-test ' })).FAL_KEY).toBe('fal-test');
  });
});
