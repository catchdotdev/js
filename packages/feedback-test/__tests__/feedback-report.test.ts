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
    expect(form.get('traceId')).toBeNull();
  });

  it("sends the page's trace it was given as traceId", () => {
    const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
    const report = buildReport(config(), 'hi', undefined, undefined, 'report-1', undefined, traceId);
    expect(report.traceId).toBe(traceId);
    expect(toFormData(report).get('traceId')).toBe(traceId);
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

describe('the email, with the Contact email field', () => {
  /** The email field of the report built with what is in the Contact email field. */
  const email = (overrides: Partial<Configuration>, contactEmail?: string) =>
    toFormData(buildReport(config(overrides), 'hi', undefined, undefined, undefined, contactEmail))
      .get('email');
  const user = { id: 'u1', email: 'set-by-the-app@example.test' };

  it('sends the address typed into the reporter in place of the one the app set', () => {
    expect(email({ user }, 'typed@example.test')).toBe('typed@example.test');
    // Without the spaces around it.
    expect(email({ user }, '  typed@example.test \n')).toBe('typed@example.test');
    // As typed otherwise: there is no format check, as on iOS and Android.
    expect(email({ user }, 'not an address')).toBe('not an address');
    // With no user set at all.
    expect(email({}, 'typed@example.test')).toBe('typed@example.test');
  });

  it('sends the address the app set when the field is left empty or not shown', () => {
    // Not shown: nothing is passed.
    expect(email({ user })).toBe('set-by-the-app@example.test');
    // Left empty, or with nothing but spaces in it.
    expect(email({ user }, '')).toBe('set-by-the-app@example.test');
    expect(email({ user }, '   ')).toBe('set-by-the-app@example.test');
  });

  it('sends no email when nothing was typed and the app set none', () => {
    for (const contactEmail of [undefined, '', '   ']) {
      expect(email({}, contactEmail)).toBeNull();
      expect(email({ user: { id: 'u1' } }, contactEmail)).toBeNull();
    }
  });
});
