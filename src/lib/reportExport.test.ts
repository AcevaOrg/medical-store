import { describe, expect, it } from 'vitest';
import { csvField, csvSafeText } from './reportExport';

describe('csv safety', () => {
  it('stops text from running as a formula', () => {
    expect(csvSafeText('=HYPERLINK("http://x")')).toBe(`'=HYPERLINK("http://x")`);
    expect(csvSafeText('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvSafeText('+923001234567')).toBe("'+923001234567");
    expect(csvSafeText('-cmd')).toBe("'-cmd");
  });
  it('leaves normal text and real numbers alone', () => {
    expect(csvSafeText('Panadol')).toBe('Panadol');
    expect(csvSafeText(-50)).toBe('-50');
    expect(csvSafeText('-50')).toBe('-50');
    expect(csvSafeText(null)).toBe('');
  });
  it('quotes fields with commas and quotes', () => {
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
  });
});
