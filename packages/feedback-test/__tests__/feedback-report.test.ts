import {
  buildReport,
  toFormData,
  metadataJsonString,
} from '../../feedback/lib/feedback-report';
import type { Configuration } from '../../feedback/lib/config';

function config(overrides: Partial<Configuration> = {}): Configuration {
  return {
    apiKey: 'ck_test',
    endpoint: 'https://api.catch.dev',
    metadata: {},
    ...overrides,
  };
}

describe('metadataJsonString', () => {
  it('returns undefined when there is no metadata', () => {
    expect(metadataJsonString({})).toBeUndefined();
  });

  it('serializes with sorted keys', () => {
    expect(metadataJsonString({ b: '2', a: '1' })).toBe('{"a":"1","b":"2"}');
  });

  it('drops metadata larger than the 16KB cap', () => {
    expect(metadataJsonString({ k: 'x'.repeat(17 * 1024) })).toBeUndefined();
  });
});

describe('buildReport', () => {
  it('stamps the web/sdk identity and carries user + environment', () => {
    const report = buildReport(
      config({ user: { id: 'u1', email: 'a@b.com' }, environment: 'staging' }),
      'it broke',
    );
    expect(report.platform).toBe('web');
    expect(report.sdk).toBe('catchdev-web');
    expect(report.sdkVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(report.message).toBe('it broke');
    expect(report.userId).toBe('u1');
    expect(report.email).toBe('a@b.com');
    expect(report.environment).toBe('staging');
    expect(report.time).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});

describe('toFormData', () => {
  it('emits every present field with the right value', () => {
    const report = buildReport(
      config({ user: { id: 'u1', email: 'a@b.com' }, metadata: { plan: 'pro' } }),
      'hello',
    );
    const form = toFormData(report);
    expect(form.get('message')).toBe('hello');
    expect(form.get('platform')).toBe('web');
    expect(form.get('sdk')).toBe('catchdev-web');
    expect(form.get('sdkVersion')).toMatch(/^\d+\.\d+\.\d+$/);
    expect(form.get('userId')).toBe('u1');
    expect(form.get('email')).toBe('a@b.com');
    expect(form.get('meta')).toBe('{"plan":"pro"}');
    expect(typeof form.get('time')).toBe('string');
    expect(form.get('reportId')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it('generates a fresh reportId per report', () => {
    const a = toFormData(buildReport(config(), 'one'));
    const b = toFormData(buildReport(config(), 'two'));
    expect(a.get('reportId')).not.toBe(b.get('reportId'));
  });

  it('omits empty optional fields and meta when there is no metadata', () => {
    const form = toFormData(buildReport(config(), 'hi'));
    expect(form.get('email')).toBeNull();
    expect(form.get('userId')).toBeNull();
    expect(form.get('environment')).toBeNull();
    expect(form.get('meta')).toBeNull();
  });

  it('appends the screenshot blob with a filename', () => {
    const report = buildReport(config(), 'with shot');
    report.image = new Blob(['x'], { type: 'image/webp' });
    report.imageFilename = 'screenshot.webp';
    const form = toFormData(report);
    const file = form.get('screenshot');
    expect(file).toBeInstanceOf(Blob);
    expect((file as File).name).toBe('screenshot.webp');
  });
});
