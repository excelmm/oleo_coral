type Cell = string | number | boolean;

interface MonthExtract {
  actuals: Cell[][];
  coverage: Cell[];
  issues: Cell[][];
}

interface TableUpdate {
  table: ExcelScript.Table;
  rows: Cell[][];
  textColumns: number[];
  dateColumn?: number;
}

function main(workbook: ExcelScript.Workbook, extractsJson: string): string {
  const actualHeaders = [
    "month", "plant", "slate", "basis_code", "day", "component", "actual_quantity",
    "basis_quantity", "actual_yield_pct", "bom_yield_pct", "sheet", "block_header", "source_row",
  ];
  const coverageHeaders = ["workbook", "month", "exported_rows", "active_blocks", "excluded_blocks", "balance_warnings"];
  const issueHeaders = [
    "workbook", "month", "sheet", "block_header", "source_row", "component",
    "bom_yield", "actual_yield", "actual_quantity", "issue",
  ];
  const extracts = JSON.parse(extractsJson) as string[];
  if (!Array.isArray(extracts) || extracts.length === 0) {
    throw new Error("No monthly workbooks were extracted. The output was left intact.");
  }
  const actuals: Cell[][] = [];
  const coverage: Cell[][] = [];
  const issues: Cell[][] = [];
  const months = new Set<string>();
  const monthly = extracts.map(extract => JSON.parse(extract) as MonthExtract);
  for (const batch of monthly) {
    const month = batch.coverage[1];
    if (typeof month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new Error("An extract has an invalid reporting month.");
    }
    if (months.has(month)) throw new Error(`More than one source workbook for ${month}. Keep one current file for that month in its source year folder.`);
    months.add(month);
    if (batch.coverage.length !== coverageHeaders.length || batch.coverage[2] !== batch.actuals.length
        || batch.issues.some(row => row.length !== issueHeaders.length || row[1] !== month)) {
      throw new Error(`The extraction summary for ${month} is inconsistent.`);
    }
    for (const row of batch.actuals) {
      const day = row[4];
      if (row.length !== actualHeaders.length || row[0] !== month
          || typeof day !== "string" || !day.startsWith(`${month}-`) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
        throw new Error(`An Actuals row for ${month} has an invalid date or column count.`);
      }
      const timestamp = Date.parse(`${day}T00:00:00Z`);
      if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== day) {
        throw new Error(`The extract contains an invalid calendar date: ${day}.`);
      }
    }
  }
  monthly.sort((left, right) => String(left.coverage[1]).localeCompare(String(right.coverage[1])));
  for (const batch of monthly) {
    coverage.push(batch.coverage);
    for (const row of batch.actuals) {
      // The supplied workbook uses Excel's 1900 date system.
      const date = Date.parse(`${row[4]}T00:00:00Z`);
      const serial = Math.round((date - Date.UTC(1899, 11, 30)) / 86400000);
      actuals.push([...row.slice(0, 4), serial, ...row.slice(5)]);
    }
    for (const row of batch.issues) issues.push(row);
  }
  if (actuals.length === 0) throw new Error("No active production rows were extracted. The output was left intact.");

  const updates: TableUpdate[] = [
    { table: requireTable(workbook, "Actuals", actualHeaders), rows: actuals, textColumns: [0, 1, 2, 3, 5, 10, 11], dateColumn: 4 },
    { table: requireTable(workbook, "SourceCoverage", coverageHeaders), rows: coverage, textColumns: [0, 1] },
    { table: requireTable(workbook, "SourceIssues", issueHeaders), rows: issues, textColumns: [0, 1, 2, 3, 5, 9] },
  ];
  requireColumns(workbook, "ProductGlossary", ["Product code", "Short name"]);
  requireColumns(workbook, "ModeRunRates", ["Unit", "Mode (slate)", "Feed basis", "Reference run rate (MT/day)"]);
  for (const update of updates) {
    if (update.table.getRange().getRowIndex() + update.rows.length + 1 > 1048576) {
      throw new Error(`${update.table.getName()} would exceed the Excel row limit.`);
    }
  }
  for (const update of updates) replaceRows(update);
  return JSON.stringify({ months: coverage.length, actualRows: actuals.length, issueRows: issues.length });
}

function requireTable(workbook: ExcelScript.Workbook, name: string, headers: string[]): ExcelScript.Table {
  const table = requireColumns(workbook, name, headers);
  const columns = table.getHeaderRowRange().getValues()[0];
  if (table.getShowTotals() || !table.getShowHeaders()
      || columns.length !== headers.length || headers.some((header, index) => header !== columns[index])) {
    throw new Error(`${name} must have the original column order, a header row, and no totals row.`);
  }
  return table;
}

function requireColumns(workbook: ExcelScript.Workbook, name: string, headers: string[]): ExcelScript.Table {
  const table = workbook.getTable(name);
  if (!table) throw new Error(`Required Excel table ${name} is missing. Use BoM Yield Data.xlsx as the template.`);
  const columns = table.getHeaderRowRange().getValues()[0];
  if (headers.some(header => !columns.includes(header))) {
    throw new Error(`Required columns are missing from ${name}.`);
  }
  return table;
}

function replaceRows(update: TableUpdate): void {
  const { table, rows, textColumns, dateColumn } = update;
  const sheet = table.getWorksheet();
  const area = table.getRange();
  const top = area.getRowIndex();
  const left = area.getColumnIndex();
  const columns = area.getColumnCount();
  const height = Math.max(rows.length, 1);
  const oldHeight = table.getRowCount();
  if (oldHeight > height) {
    sheet.getRangeByIndexes(top + height + 1, left, oldHeight - height, columns).clear(ExcelScript.ClearApplyTo.contents);
  }
  table.resize(sheet.getRangeByIndexes(top, left, height + 1, columns));
  for (const column of textColumns) {
    sheet.getRangeByIndexes(top + 1, left + column, height, 1).setNumberFormat("@");
  }
  if (dateColumn !== undefined) {
    sheet.getRangeByIndexes(top + 1, left + dateColumn, height, 1).setNumberFormat("yyyy-mm-dd");
  }
  if (rows.length === 0) {
    table.getRangeBetweenHeaderAndTotal().clear(ExcelScript.ClearApplyTo.contents);
    return;
  }
  for (let offset = 0; offset < rows.length; offset += 1000) {
    const batch = rows.slice(offset, offset + 1000).map(row => row.map(value => asCellValue(value)));
    sheet.getRangeByIndexes(top + 1 + offset, left, batch.length, columns).setValues(batch);
  }
}

function asCellValue(value: Cell): Cell {
  // Keep labels from the source as text even when they resemble an Excel formula.
  return typeof value === "string" && /^[=+\-@']/.test(value) ? `'${value}` : value;
}
