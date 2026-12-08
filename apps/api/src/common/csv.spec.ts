// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';

import { csvRow } from './csv';

describe('csvRow', () => {
  it('quotes cells and preserves commas, quotes, and line breaks', () => {
    expect(csvRow(['Visitor, Inc.', 'She said "hello"', 'line one\nline two', 42, null])).toBe(
      '"Visitor, Inc.","She said ""hello""","line one\nline two","42",""\r\n',
    );
  });

  it.each(['=SUM(A1:A2)', '+1+1', '-1+1', '@SUM(A1:A2)', '\t=1+1', '\r=1+1'])(
    'neutralizes formula-like input %j',
    (value) => {
      expect(csvRow([value])).toBe(`"'${value}"\r\n`);
    },
  );
});
