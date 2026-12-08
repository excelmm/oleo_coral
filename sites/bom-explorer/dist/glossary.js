"use strict";

const maxGlossaryFile = 5 * 1024 * 1024;
const maxGlossaryPart = 2 * 1024 * 1024;
const decoder = new TextDecoder();

function glossaryArchive(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const word = (offset) => view.getUint16(offset, true);
  const long = (offset) => view.getUint32(offset, true);
  const entries = new Map();
  let footer = bytes.length - 22;
  const oldest = Math.max(0, footer - 65535);
  while (footer >= oldest && (long(footer) !== 0x06054b50 || footer + 22 + word(footer + 20) !== bytes.length)) footer--;
  if (footer < oldest) throw new Error("Choose an Excel .xlsx glossary.");

  let cursor = long(footer + 16);
  for (let count = word(footer + 10); count > 0; count--) {
    if (cursor + 46 > footer || long(cursor) !== 0x02014b50) throw new Error("The workbook archive could not be read.");
    const nameLength = word(cursor + 28);
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    entries.set(name, {
      method: word(cursor + 10), compressed: long(cursor + 20),
      size: long(cursor + 24), offset: long(cursor + 42),
    });
    cursor += 46 + nameLength + word(cursor + 30) + word(cursor + 32);
  }

  return async (name) => {
    const entry = entries.get(name);
    if (!entry) throw new Error("The workbook is missing a required sheet or file.");
    if (entry.size > maxGlossaryPart || entry.offset + 30 > footer || long(entry.offset) !== 0x04034b50) {
      throw new Error("The glossary contains a sheet that is too large or invalid.");
    }
    const start = entry.offset + 30 + word(entry.offset + 26) + word(entry.offset + 28);
    const end = start + entry.compressed;
    if (end > footer) throw new Error("The workbook archive is incomplete.");
    const compressed = bytes.subarray(start, end);
    if (entry.method === 0 && compressed.length === entry.size) return decoder.decode(compressed);
    if (entry.method !== 8) throw new Error("Save the glossary as a standard .xlsx workbook.");
    const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    const reader = stream.getReader();
    const output = new Uint8Array(entry.size);
    let written = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (written + value.length > output.length) throw new Error("The glossary archive is invalid.");
        output.set(value, written);
        written += value.length;
      }
    } finally {
      await reader.cancel();
    }
    if (written !== entry.size) throw new Error("The glossary archive is incomplete.");
    return decoder.decode(output);
  };
}

const glossaryTags = (document, tag) => [...document.getElementsByTagNameNS("*", tag)];
const richGlossaryText = (element) => glossaryTags(element, "t").map((text) => text.textContent).join("");

async function readGlossary(file) {
  if (file.size > maxGlossaryFile) throw new Error("Choose a glossary workbook smaller than 5 MB.");
  const read = glossaryArchive(await file.arrayBuffer());
  const xml = async (path) => {
    const contents = new DOMParser().parseFromString(await read(path), "application/xml");
    if (glossaryTags(contents, "parsererror").length) throw new Error("The glossary workbook contains invalid XML.");
    return contents;
  };
  const [workbook, relationships] = await Promise.all([xml("xl/workbook.xml"), xml("xl/_rels/workbook.xml.rels")]);
  const sheets = glossaryTags(workbook, "sheet");
  const productsSheet = sheets.find((item) => item.getAttribute("name") === "Products");
  if (!productsSheet) throw new Error("The workbook needs a sheet named Products.");
  const rateSheet = sheets.find((item) => item.getAttribute("name") === "Mode run rates");
  const relations = glossaryTags(relationships, "Relationship");
  const stringRelation = relations.find((item) => item.getAttribute("Type")?.endsWith("/sharedStrings"));
  const part = (relation) => {
    if (!relation || relation.getAttribute("TargetMode") === "External") throw new Error("The workbook sheet could not be located.");
    return new URL(relation.getAttribute("Target"), "https://workbook.invalid/xl/workbook.xml").pathname.slice(1);
  };
  const readSheet = (sheet) => xml(part(relations.find((item) => item.getAttribute("Id") === sheet.getAttribute("r:id"))));
  const [products, modeRates, stringTable] = await Promise.all([
    readSheet(productsSheet), rateSheet ? readSheet(rateSheet) : null, stringRelation ? xml(part(stringRelation)) : null,
  ]);
  const strings = stringTable ? glossaryTags(stringTable, "si").map(richGlossaryText) : [];
  const cellValue = (cell) => {
    if (!cell) return "";
    const type = cell.getAttribute("t");
    if (type === "inlineStr") return richGlossaryText(cell).trim();
    const value = glossaryTags(cell, "v")[0]?.textContent ?? "";
    return (type === "s" && value ? strings[Number(value)] ?? "" : value).trim();
  };
  const rows = (sheet, columns) => glossaryTags(sheet, "row").map((row) => {
    const cells = glossaryTags(row, "c");
    return [...columns].map((column) => cellValue(cells.find((cell) => cell.getAttribute("r")?.replace(/\d+$/, "") === column)));
  });
  const [productHead = [], ...productRows] = rows(products, "AB");
  if (productHead[0]?.toLowerCase() !== "product code" || productHead[1]?.toLowerCase() !== "short name") {
    throw new Error("The Products sheet needs Product code and Short name in the first row.");
  }
  const names = new Map();
  for (const [code, alias] of productRows) {
    if (!alias) continue;
    if (!code) throw new Error("A short name is missing its product code.");
    const key = code.toLowerCase();
    if (names.has(key) && names.get(key) !== alias) throw new Error("Conflicting short names for " + code + ".");
    names.set(key, alias);
  }

  if (!modeRates) return { names, rates: null };
  const [rateHead = [], ...rateRows] = rows(modeRates, "ABCD");
  const headings = ["unit", "mode (slate)", "feed basis", "reference run rate (mt/day)"];
  if (headings.some((heading, index) => rateHead[index]?.toLowerCase() !== heading)) {
    throw new Error("The Mode run rates sheet needs Unit, Mode (slate), Feed basis and Reference run rate (MT/day) in the first row.");
  }
  const rates = new Map();
  for (const [unit, slate, basis, rawRate] of rateRows) {
    if (!rawRate) continue;
    if (!unit || !slate || !basis) throw new Error("A reference rate is missing its unit, slate or feed basis.");
    const label = unit + " / " + slate + " / " + basis;
    const rate = Number(rawRate);
    if (!Number.isFinite(rate) || rate <= 0) throw new Error("Enter a positive run rate in MT/day for " + label + ".");
    const key = modeRateKey(unit, slate, basis);
    if (rates.has(key) && rates.get(key) !== rate) throw new Error("Conflicting reference run rates for " + label + ".");
    rates.set(key, rate);
  }
  return { names, rates };
}
