export {};

declare const require: (name: string) => any;
const { readdirSync, readFileSync } = require('node:fs');

const sources: [string, string][] = readdirSync('src', { recursive: true })
  .map((file: string) => file.replaceAll('\\', '/'))
  .filter(
    (file: string) => /\.tsx?$/.test(file) && !file.startsWith('__tests__/'),
  )
  .map((file: string) => [file, readFileSync(`src/${file}`, 'utf8')]);

/**
 * The server keeps the names `password` and `new_password` for the login secret, so a check
 * of field names cannot find a leaked password. The brand `AuthText` does: only the native
 * derivation may make one.
 */
describe('AuthText', () => {
  it('is created only by the derivation', () => {
    const makers = sources
      .filter(([, text]) =>
        /\bas (?:unknown as )?AuthText\b|(?<!\w)<AuthText>|: \w+ is AuthText\b/.test(
          text,
        ),
      )
      .map(([file]) => file);
    expect(makers).toEqual(['ConcordCrypto.ts']);
  });

  it('is what every password field of a request holds', () => {
    // ponytail: reads the text, so it finds only literal fields.
    const values = sources.flatMap(([file, text]) =>
      [
        ...text.matchAll(
          /\b(?:current_password|new_password)\b['"]?\]?\s*(?::|=(?!=))\s*([\w.]+)/g,
        ),
      ].map(([, value]) => `${file}: ${value}`),
    );
    expect(values.length).toBeGreaterThan(0);
    const api = sources.find(([file]) => file === 'core/ConcordApi.ts');
    const passwords = [
      ...(api?.[1] ?? '').matchAll(/\bpassword: ([\w.]+)/g),
    ].map(([, value]) => value);
    expect(passwords).toEqual(['input.auth']);
    expect(values.filter(value => !/\.auth$/.test(value))).toEqual([]);
    const bodies = sources
      .filter(([, text]) =>
        /JSON\.stringify\(\{[^}]*\b(?:(?:password|current_password|new_password)\s*[,}]|password:(?!\s*[\w.]+\.auth\b))/.test(
          text,
        ),
      )
      .map(([file]) => file);
    expect(bodies).toEqual([]);
  });
});
