type Cell = string | number | boolean;
type InputRow = [number, string, Cell, Cell, Cell];

function main(workbook: ExcelScript.Workbook, fileName: string, reportingYear: number): string {
  const bomHeaders = ["bom component", "yield bom", "yield actual", "quantity actual"];
  const dayTab = /^(0?[1-9]|[12][0-9]|3[01]),?$/;
  const componentCode = /^[a-z][a-z0-9]*-/i;
  const month = reportingMonth(fileName, reportingYear);
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5));
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const actuals: Cell[][] = [];
  const issues: Cell[][] = [];
  const days = new Set<number>();
  const modeLabels = new Map<string, string[]>();
  let active = 0;
  let excluded = 0;
  let balanceWarnings = 0;
  const sheets: { tab: string; day: number; sheet: ExcelScript.Worksheet }[] = [];
  for (const sheet of workbook.getWorksheets()) {
    const tab = sheet.getName();
    // Older workbooks have numeric tab names such as "2 ", "3 0" and "30,".
    const match = dayTab.exec(tab.replace(/\s+/g, ""));
    if (match && sheet.getVisibility() === ExcelScript.SheetVisibility.visible) {
      sheets.push({ tab, day: Number(match[1]), sheet });
    }
  }
  sheets.sort((left, right) => left.day - right.day);

  for (const { tab, day, sheet } of sheets) {
    const used = sheet.getUsedRange(true);
    if (!used) {
      issues.push([fileName, month, tab, "", "", "", "", "", "", "Blank day tab; no production values."]);
      continue;
    }
    if (days.has(day)) throw new Error(`${fileName}: duplicate day tab ${tab}.`);
    days.add(day);
    const startRow = used.getRowIndex();
    const startColumn = used.getColumnIndex();
    const cells = used.getValues();
    const date = `${month}-${String(day).padStart(2, "0")}`;
    let foundHeader = false;

    for (let row = 0; row < cells.length; row++) {
      for (let column = 0; column < cells[row].length; column++) {
        if (clean(cells[row][column]).toLowerCase() !== bomHeaders[0]) continue;
        const header = excelColumn(startColumn + column) + (startRow + row + 1);
        const location = `${tab}!${header}`;
        foundHeader = true;
        const recognised = bomHeaders.every((label, index) => clean(cells[row][column + index]).toLowerCase() === label);
        const entries: InputRow[] = [];
        for (let line = row + 1; line < cells.length; line++) {
          const code = clean(cells[line][column]);
          if (!componentCode.test(code)) break;
          entries.push([startRow + line + 1, code, cells[line][column + 1], cells[line][column + 2], cells[line][column + 3]]);
        }

        const plant = clean(cells[row - 1]?.[column]);
        const last = entries[entries.length - 1];
        const products = entries.slice(0, -1);
        let problem = day > lastDay ? "Invalid calendar day" : "";
        if (!problem) {
          problem = recognised
            ? blockProblem(plant, last, products, startColumn + column, tab, location)
            : "Unrecognised BOM headers";
        }
        const auditPrefix: Cell[] = [fileName, month, tab, header];
        if (problem) {
          excluded++;
          if (entries.length === 0) issues.push([...auditPrefix, "", "", "", "", "", problem]);
          for (const entry of entries) issues.push([...auditPrefix, ...entry, problem]);
          continue;
        }

        const basis = last[4] as number;
        if (basis === 0) continue;
        active++;
        const labels = [plant, products[0][1], last[1]];
        const mode = JSON.stringify(labels.map(label => label.toLowerCase()));
        if (!modeLabels.has(mode)) modeLabels.set(mode, labels);
        const canonicalLabels = modeLabels.get(mode) as string[];
        let total = 0;
        for (const [sourceRow, code, bomYield, actualYield, quantity] of products) {
          const actual = quantity === "" ? 0 : quantity as number;
          total += actual;
          actuals.push([
            month, ...canonicalLabels, date, code, actual, basis,
            percent(actualYield as number), typeof bomYield === "number" ? percent(bomYield) : "",
            tab, header, sourceRow,
          ]);
        }
        const difference = total - basis;
        if (Math.abs(difference) > 1) {
          balanceWarnings++;
          const roundedDifference = Number(difference.toPrecision(6));
          const display = roundedDifference > 0 ? `+${roundedDifference}` : String(roundedDifference);
          issues.push([...auditPrefix, "", "", "", "", "", `Included using reported basis; output minus basis = ${display}`]);
        }
      }
    }
    if (!foundHeader) throw new Error(`${fileName}: day tab ${tab} has no BOM headers.`);
  }
  if (days.size === 0) throw new Error(`${fileName}: no non-empty visible day tabs were found.`);
  if (active === 0 && excluded > 0) throw new Error(`${fileName}: every production block was excluded or inactive. Check the source before replacing its month.`);
  return JSON.stringify({
    actuals,
    coverage: [fileName, month, actuals.length, active, excluded, balanceWarnings],
    issues,
  });
}

function blockProblem(plant: string, basis: InputRow | undefined, products: InputRow[], column: number, tab: string, location: string): string {
  if (!plant) return `${location}: missing plant title above header.`;
  if (!basis || products.length === 0) return `${location}: expected output rows and a final basis row.`;
  const basisQuantity = basis[4];
  if (typeof basisQuantity !== "number" || !Number.isFinite(basisQuantity) || basisQuantity < 0) {
    return `${tab}!${excelColumn(column + 3)}${basis[0]}: missing or invalid basis quantity.`;
  }
  if (basisQuantity === 0) {
    return products.some(row => typeof row[4] === "number" && row[4] !== 0)
      ? `${location}: output quantity is nonzero with a zero basis.` : "";
  }
  if (typeof basis[3] !== "number" || !close(basis[3], 1)) {
    return `${location}: the last coded row lacks the expected 100% basis yield.`;
  }
  const codes = new Set<string>();
  for (const [row, code, , actualYield, quantity] of products) {
    const actualCell = `${tab}!${excelColumn(column + 2)}${row}`;
    const actual = quantity === "" && actualYield === 0 ? 0 : quantity;
    if (typeof actualYield !== "number" || !Number.isFinite(actualYield)) {
      return `${actualCell}: missing or invalid actual yield${actualYield === "" ? "" : ` (${actualYield})`}.`;
    }
    if (typeof actual !== "number" || !close(actualYield, actual / basisQuantity)) {
      return `${actualCell}: actual yield does not reconcile to the row quantity divided by the reported basis.`;
    }
    const product = code.toLowerCase();
    if (codes.has(product)) return `${location}: duplicate product code ${code}.`;
    codes.add(product);
  }
  return "";
}

function reportingMonth(fileName: string, reportingYear: number): string {
  const iso = fileName.match(/(?:^|[^0-9])([0-9]{4})[-_](0[1-9]|1[0-2])(?=[^0-9]|$)/);
  if (iso && Number(iso[1]) >= 1900) return `${iso[1]}-${iso[2]}`;
  const aliases = [
    ["jan", "january", "januari"], ["feb", "february", "februari"], ["mar", "march", "maret"],
    ["apr", "april"], ["may", "mei"], ["jun", "june", "juni"], ["jul", "july", "juli"],
    ["aug", "august", "agu", "agustus"], ["sep", "sept", "september"],
    ["oct", "october", "okt", "oktober"], ["nov", "november"], ["dec", "december", "des", "desember"],
  ];
  const tokens = fileName.toLowerCase().match(/[a-z]+|[0-9]+/g) ?? [];
  const months = aliases.map((names, index) => names.some(name => tokens.includes(name)) ? index + 1 : 0)
    .filter(number => number !== 0);
  const years = tokens.filter(token => /^[0-9]{4}$/.test(token));
  const year = years.length === 1 ? Number(years[0]) : reportingYear;
  if (months.length !== 1 || years.length > 1 || !Number.isInteger(year) || year < 1900 || year > 9999) {
    throw new Error(`${fileName}: use one reporting month and year in the filename, for example BoM 2026-11.xlsx.`);
  }
  return `${year}-${String(months[0]).padStart(2, "0")}`;
}

function clean(value: Cell | undefined): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

function close(left: number, right: number): boolean {
  return Number.isFinite(left) && Number.isFinite(right)
    && Math.abs(left - right) <= Math.max(1e-6, Math.abs(left) * 1e-9, Math.abs(right) * 1e-9);
}

function percent(value: number): number {
  return Number((value * 100).toFixed(6));
}

function excelColumn(index: number): string {
  let letters = "";
  for (let column = index + 1; column > 0; column = Math.floor((column - 1) / 26)) {
    letters = String.fromCharCode(65 + (column - 1) % 26) + letters;
  }
  return letters;
}
