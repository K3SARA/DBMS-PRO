/** Saves rows as a CSV file that Excel opens correctly */
export const downloadCsv = (fileName: string, rows: (string | number | null | undefined)[][]) => {
  // A leading = + - or @ in a typed name would run as a formula in Excel
  const cell = (v: string | number | null | undefined) =>
    typeof v === 'number' ? String(v) : `"${(v ?? '').replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob(['\ufeff' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};
