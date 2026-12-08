// SPDX-License-Identifier: AGPL-3.0-only

type CsvValue = string | number | null | undefined;

/** Quotes every cell and neutralizes spreadsheet formulas before escaping CSV syntax. */
export function csvRow(values: readonly CsvValue[]): string {
  return `${values.map(csvCell).join(',')}\r\n`;
}

function csvCell(value: CsvValue): string {
  const text = value === null || value === undefined ? '' : String(value);
  const safe = /^[\s\p{C}\p{Z}]*[=+\-@]/u.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}
