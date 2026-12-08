"use strict";

const dataset = globalThis.YIELD_DATA;
const byId = (id) => document.getElementById(id);
const getDate = (day) => new Date(day + "T00:00:00Z");
const dateFormat = (options) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options });
const longDate = dateFormat({ weekday: "short", day: "numeric", month: "short", year: "numeric" });
const shortDate = dateFormat({ day: "numeric", month: "short", year: "numeric" });
const monthFormat = dateFormat({ month: "long", year: "numeric" });
const numberFormat = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 });
const oneDecimalFormat = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const outputInTonnes = (kilograms) => oneDecimalFormat.format(kilograms / 1000);
const outputQuantityHeading = (showTotal) => showTotal ? "Total qty (MT)" : "Avg qty (MT/day)";
const outputQuantityText = (entry, showTotal) => outputInTonnes(showTotal ? entry.totalOutput : entry.averageOutput);
const palette = ["#a85d16", "#5d7cc0", "#bc647f", "#73a751", "#8467b2", "#3d8ba1", "#db764f", "#b69831", "#786958", "#9aaad2", "#db9ec3", "#6dabb1", "#74878f", "#ad714c"];
const yieldLabel = (value) => value == null ? "—" : oneDecimalFormat.format(value) + "%";
const countLabel = (count, word) => count + " " + word + (count === 1 ? "" : "s");
const productName = (code, names) => names.get(code.toLowerCase()) ?? code;
const modeRateKey = (unit, slate, basis) => JSON.stringify([unit, slate, basis].map((value) => value.trim().toLowerCase()));
const todayFormat = dateFormat({ timeZone: "Asia/Singapore", year: "numeric", month: "2-digit", day: "2-digit" });

function reportingToday(now = new Date()) {
  const parts = Object.fromEntries(todayFormat.formatToParts(now).map(({ type, value }) => [type, value]));
  return parts.year + "-" + parts.month + "-" + parts.day;
}

function node(tag, className, label) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (label != null) item.textContent = label;
  return item;
}

function groupByUnit(dates) {
  const groups = new Map(dataset.units.map((unit) => [unit, new Map()]));
  for (const day of dates) {
    for (const { unit, slate, basis, tab, header, feed, components } of dataset.days[day]) {
      const entries = groups.get(unit);
      const id = JSON.stringify([slate.toLowerCase(), basis.toLowerCase()]);
      if (!entries.has(id)) entries.set(id, { id, unit, slate, basis, feed: 0, dates: new Set(), sources: [], products: new Map() });
      const entry = entries.get(id);
      entry.feed += feed;
      entry.dates.add(day);
      entry.sources.push({ day, header, tab });
      for (const [code, output, bom] of components) {
        const key = code.toLowerCase();
        if (!entry.products.has(key)) entry.products.set(key, { code, output: 0, bomOutput: 0, bomBlocks: 0 });
        const product = entry.products.get(key);
        product.output += output;
        if (bom !== null) {
          product.bomOutput += bom * feed;
          product.bomBlocks++;
        }
      }
    }
  }
  for (const entries of groups.values()) {
    for (const entry of entries.values()) {
      const usedColors = new Set();
      entry.components = [...entry.products.values()].sort((a, b) => a.code.localeCompare(b.code)).map((product) => {
        const main = product.code.toLowerCase() === entry.slate.toLowerCase();
        let hash = 0;
        for (const letter of product.code.toLowerCase()) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
        const colors = palette.slice(hash % palette.length).concat(palette.slice(0, hash % palette.length));
        const color = main ? "var(--main)" : colors.find((value) => !usedColors.has(value)) ?? colors[0];
        usedColors.add(color);
        return {
          code: product.code, main, color, totalOutput: product.output, averageOutput: product.output / entry.dates.size,
          actual: 100 * product.output / entry.feed,
          bom: product.bomBlocks === entry.sources.length ? product.bomOutput / entry.feed : null,
        };
      }).sort((a, b) => Number(b.main) - Number(a.main) || b.actual - a.actual || a.code.localeCompare(b.code));
      entry.actualTotal = entry.components.reduce((sum, product) => sum + product.actual, 0);
      entry.totalOutput = entry.components.reduce((sum, product) => sum + product.totalOutput, 0);
      entry.averageOutput = entry.totalOutput / entry.dates.size;
      entry.bomTotal = entry.components.reduce((sum, product) => sum + (product.bom ?? 0), 0);
      entry.bomMissing = entry.components.filter((product) => product.bom === null).length;
    }
  }
  return groups;
}

function readSelection(state) {
  if (state.mode === "day") {
    const day = byId("day").value;
    const dates = state.available.has(day) ? [day] : [];
    return {
      dates, day,
      text: day ? longDate.format(getDate(day)) + (dates.length ? "" : " · No actual yields for this day") : "Choose a reporting day"
    };
  }
  if (state.mode === "pick") {
    const dates = [...state.picked].sort();
    return { dates, text: dates.length ? countLabel(dates.length, "selected day") : "Pick one or more reporting days" };
  }
  if (state.mode === "month" || state.mode === "year") {
    const value = byId("report-" + state.mode).value;
    if (!value) return { dates: [], text: "Choose a reporting " + state.mode };
    const period = reportingPeriod(state.mode, value, state.available);
    const covered = period.intervals.filter((interval) => interval.dates.length).length;
    const coverage = covered + " of " + period.intervals.length + (period.daily ? " days" : " months") + " with actuals";
    return { dates: period.dates, period, text: period.title + " · " + coverage };
  }
  const from = byId("from").value;
  const to = byId("to").value;
  if (!from || !to) return { dates: [], text: "Choose a start and end date" };
  if (from > to) return { dates: [], text: "Select an end date on or after the start date" };
  const dates = state.dates.filter((day) => day >= from && day <= to);
  const calendarDays = (getDate(to) - getDate(from)) / 86400000 + 1;
  const dateText = shortDate.formatRange(getDate(from), getDate(to));
  return { dates, text: dateText + " · " + dates.length + " of " + calendarDays + " days have actuals" };
}

function renderCalendar(state) {
  const month = byId("month").value;
  const [year, monthNumber] = month.split("-").map(Number);
  const first = (getDate(month + "-01").getUTCDay() + 6) % 7;
  const last = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const calendar = byId("calendar-days");
  calendar.replaceChildren();
  for (const weekday of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) {
    calendar.append(node("span", "calendar-label", weekday));
  }
  for (let i = 0; i < first; i++) calendar.append(node("span"));
  for (let i = 1; i <= last; i++) {
    const day = month + "-" + String(i).padStart(2, "0");
    const button = node("button", "calendar-day", i);
    button.type = "button";
    button.dataset.date = day;
    button.disabled = !state.available.has(day);
    button.setAttribute("aria-label", longDate.format(getDate(day)) + (button.disabled ? ", no actual yields" : ""));
    button.setAttribute("aria-pressed", String(state.picked.has(day)));
    calendar.append(button);
  }
  const chosen = byId("chosen-dates");
  chosen.replaceChildren();
  for (const day of [...state.picked].sort()) {
    const chip = node("button", "quiet-button date-chip", shortDate.format(getDate(day)));
    const cross = node("span", "chip-remove", "×");
    cross.setAttribute("aria-hidden", "true");
    chip.type = "button";
    chip.dataset.date = day;
    chip.setAttribute("aria-label", "Remove " + longDate.format(getDate(day)));
    chip.append(cross);
    chosen.append(chip);
  }
  byId("clear").disabled = !state.picked.size;
}

function productTable(entry, { names, showBom, showTotalQty, limit = Infinity, showCodes = false }) {
  const table = node("table", "component-table");
  const header = table.createTHead().insertRow();
  const quantityHeading = outputQuantityHeading(showTotalQty);
  for (const heading of showBom ? ["Product", quantityHeading, "Actual", "BoM"] : ["Product", quantityHeading, "Actual"]) {
    const cell = node("th", "", heading);
    cell.scope = "col";
    if (heading === quantityHeading) {
      cell.className = "output-quantity-heading";
      cell.title = showTotalQty ? "Total output in metric tonnes for the selected dates" : "Average output in metric tonnes per day this slate and feed basis ran";
    }
    header.append(cell);
  }
  const body = table.createTBody();
  for (const product of entry.components.slice(0, limit)) {
    const row = body.insertRow();
    const component = node("th", "component-name" + (product.main ? " main-product" : ""));
    component.scope = "row";
    const color = node("i", "key-color");
    color.style.background = product.color;
    const name = productName(product.code, names);
    const label = node("span", "product-name", name);
    if (name !== product.code) {
      label.title = product.code;
      if (showCodes) label.append(node("small", "original-code", product.code));
    }
    component.append(color, label);
    row.append(component);
    row.insertCell().textContent = outputQuantityText(product, showTotalQty);
    row.insertCell().textContent = yieldLabel(product.actual);
    if (showBom) {
      const cell = row.insertCell();
      cell.textContent = yieldLabel(product.bom);
      if (product.bom === null) cell.title = "BoM yield unavailable for the full selection";
    }
  }
  return table;
}

function openRecipe(entry, { names, showTotalQty }) {
  byId("recipe-title").textContent = productName(entry.slate, names);
  byId("recipe-unit").textContent = entry.unit;
  const feedName = productName(entry.basis, names);
  byId("recipe-basis").textContent = "Feed basis · " + (feedName === entry.basis ? feedName : feedName + " (" + entry.basis + ")");

  const note = node("p", "", countLabel(entry.dates.size, "reporting day") + " · Total feed quantity " + numberFormat.format(entry.feed));
  const table = productTable(entry, { names, showBom: true, showTotalQty, showCodes: true });
  const footer = table.createTFoot().insertRow();
  const totalLabel = node("th", "", "Total");
  totalLabel.scope = "row";
  footer.append(totalLabel);
  footer.insertCell().textContent = outputQuantityText(entry, showTotalQty);
  footer.insertCell().textContent = yieldLabel(entry.actualTotal);
  footer.insertCell().textContent = yieldLabel(entry.bomMissing ? null : entry.bomTotal);

  const references = node("details", "recipe-sources");
  references.append(node("summary", "", "Worksheet references (" + entry.sources.length + ")"));
  const list = node("ul");
  for (const { day, header, tab } of entry.sources) {
    const filename = dataset.sources[day.slice(0, 7)];
    list.append(node("li", "", [shortDate.format(getDate(day)), filename, tab + "!" + header].filter(Boolean).join(" · ")));
  }
  references.append(list);
  byId("recipe-content").replaceChildren(note, table, references);
  byId("recipe-dialog").showModal();
}

function makeSeries(entry, scale, series, view) {
  const isBom = series === "bom";
  const heading = isBom ? "BoM" : "Actual";
  const slateName = productName(entry.slate, view.names);
  const button = node("button", "variant " + (isBom ? "reference-series" : "actual-series"));
  button.type = "button";
  button.setAttribute("aria-label", "View " + heading + " yield details for " + slateName);
  button.addEventListener("click", () => openRecipe(entry, view));

  const well = node("span", "bar-well");
  const stack = node("span", "stack");
  const total = isBom ? entry.bomTotal : entry.actualTotal;
  if (isBom && entry.bomMissing === entry.components.length) {
    stack.classList.add("missing");
    stack.append(node("span", "no-value", "N/A"));
    stack.title = "No comparable BoM yields for the selected runs";
  } else {
    stack.style.height = "calc(var(--plot-height) * " + (total / scale) + ")";
    for (const product of entry.components) {
      const share = product[series];
      if (!(share > 0)) continue;
      const segment = node("span", "segment");
      segment.style.height = (share / total) * 100 + "%";
      segment.style.background = product.color;
      const name = productName(product.code, view.names);
      segment.title = (name === product.code ? name : name + " (" + product.code + ")") + " · " + heading + " " + yieldLabel(share);
      stack.append(segment);
    }
  }
  well.append(stack);
  button.append(well, node("span", "plot-label", isBom && entry.bomMissing && entry.bomMissing < entry.components.length ? "BoM*" : heading));
  return button;
}

function makeChart(entry, scale, view) {
  const chart = node("div", "chart");
  const axis = node("div", "axis");
  const plot = node("div", "plot");
  const grid = node("div", "plot-grid");
  grid.setAttribute("aria-hidden", "true");
  for (const share of [0, 25, 50, 75, 100]) {
    const bottom = (share / scale) * 100 + "%";
    const tick = node("span", "", yieldLabel(share));
    const line = node("i", "grid-line" + (share === 0 ? " base" : ""));
    tick.style.bottom = line.style.bottom = bottom;
    axis.append(tick);
    grid.append(line);
  }
  plot.append(grid, makeSeries(entry, scale, "actual", view));
  if (view.showBom) plot.append(makeSeries(entry, scale, "bom", view));
  chart.append(axis, plot);
  return chart;
}

function slateOptionName(entry, entries, names) {
  const name = productName(entry.slate, names);
  const duplicates = entries.filter((other) => name.toLowerCase() === productName(other.slate, names).toLowerCase());
  if (duplicates.length < 2) return name;
  const feed = productName(entry.basis, names);
  const sameFeed = duplicates.some((other) => other !== entry && productName(other.basis, names).toLowerCase() === feed.toLowerCase());
  return [name, feed, sameFeed ? entry.slate : ""].filter(Boolean).join(" · ");
}

function modeRunRate(entry) {
  return entry?.dates.size ? entry.feed / entry.dates.size / 1000 : null;
}

function showModeRate(row, entry, modeRates) {
  const rate = modeRunRate(entry);
  const reference = entry ? modeRates.get(modeRateKey(entry.unit, entry.slate, entry.basis)) : undefined;
  const actual = node("span", "actual-run-rate");
  actual.title = "Total feed for this slate and feed basis divided by the number of days it ran";
  actual.append(document.createTextNode("Mode run rate "), node("strong", "", rate === null ? "—" : oneDecimalFormat.format(rate) + " MT/day"));
  const percentage = rate !== null && reference !== undefined ? rate / reference * 100 : null;
  if (Number.isFinite(percentage)) {
    const label = node("span", "run-rate-percent", "(" + yieldLabel(percentage) + ")");
    label.title = "Actual run rate as a percentage of this mode’s reference rate";
    actual.append(document.createTextNode(" "), label);
  }
  row.replaceChildren(actual);
  if (reference !== undefined) {
    row.append(node("span", "reference-run-rate", "Reference " + oneDecimalFormat.format(reference) + " MT/day"));
  }
}

function makeUnit(unit, entries, scale, selection, state) {
  const panel = node("section", "unit");
  const head = node("header", "unit-head");
  const number = unit.match(/\d+$/)?.[0];
  if (number) {
    const mark = node("span", "unit-mark", (unit.startsWith("Distillation") ? "D" : "P") + number);
    mark.setAttribute("aria-hidden", "true");
    head.append(mark);
  }
  const unitLabel = node("div");
  unitLabel.append(node("h3", "", unit));
  if (entries.length > 1) unitLabel.append(node("p", "unit-count", countLabel(entries.length, "slate option")));
  head.append(unitLabel);
  panel.append(head);
  const rateRow = node("p", "unit-rate");
  if (!entries.length) {
    showModeRate(rateRow, null, state.modeRates);
    panel.append(rateRow, node("p", "unit-empty", selection.dates.length || selection.day ? "No actual yields on selected dates" : "Choose reporting dates"));
    return panel;
  }

  const controls = node("div", "slate-controls");
  const content = node("div", "slate-content");
  const showBom = byId("show-bom").checked;
  const view = {
    names: state.names, modeRates: state.modeRates, showBom,
    showTotalQty: byId("show-total-qty").checked,
    limit: byId("show-products").checked ? Infinity : 4,
  };
  const renderSlate = (entry) => {
    showModeRate(rateRow, entry, view.modeRates);
    const basis = node("p", "slate-meta");
    const feed = node("span", "", productName(entry.basis, view.names));
    if (feed.textContent !== entry.basis) feed.title = entry.basis;
    basis.append(document.createTextNode("Feed · "), feed, document.createTextNode(" · Total qty " + numberFormat.format(entry.feed) + " · " + countLabel(entry.dates.size, "day")));
    const body = node("div", "slate-body" + (showBom ? " with-reference" : ""));
    const products = node("div", "product-key");
    products.append(productTable(entry, view));
    const details = node("button", "product-details", entry.components.length > view.limit ? "View all " + entry.components.length + " products" : "View yield details");
    details.type = "button";
    details.setAttribute("aria-label", details.textContent + " for " + productName(entry.slate, view.names));
    details.addEventListener("click", () => openRecipe(entry, view));
    products.append(details);
    if (showBom && entry.bomMissing && entry.bomMissing < entry.components.length) {
      products.append(node("p", "partial-bom", "* Partial BoM reference"));
    }
    body.append(makeChart(entry, scale, view), products);
    content.replaceChildren(basis, body);
  };

  let selected = entries.find((entry) => entry.id === state.slates.get(unit)) ?? entries[0];
  if (selection.period) {
    const label = selection.period.daily ? "View daily trends" : "View monthly trends";
    const trend = node("button", "quiet-button trend-button", label);
    trend.type = "button";
    trend.setAttribute("aria-haspopup", "dialog");
    trend.setAttribute("aria-label", label + " for " + unit);
    trend.addEventListener("click", () => openUnitTrend(unit, entries, selected, selection.period, view));
    head.append(trend);
  }
  if (entries.length === 1) {
    const label = node("p", "slate-name", productName(selected.slate, view.names));
    if (label.textContent !== selected.slate) label.title = selected.slate;
    controls.append(label);
  } else {
    const label = node("label", "field slate-field");
    const select = node("select", "slate-select");
    select.setAttribute("aria-label", "Slate and feed for " + unit);
    for (const entry of entries) {
      const option = node("option", "", slateOptionName(entry, entries, view.names));
      option.value = entry.id;
      select.append(option);
    }
    select.value = selected.id;
    select.addEventListener("change", () => {
      selected = entries.find((candidate) => candidate.id === select.value);
      state.slates.set(unit, selected.id);
      renderSlate(selected);
    });
    label.append(node("span", "", "Slate"), select);
    controls.append(label);
  }
  panel.append(controls, rateRow, content);
  renderSlate(selected);
  return panel;
}

function renderBoard(state) {
  const selection = readSelection(state);
  const groups = groupByUnit(selection.dates);
  const entries = [...groups.values()].flatMap((group) => [...group.values()]);
  const unitsCovered = [...groups.values()].filter((group) => group.size).length;
  const scale = entries.reduce((top, entry) => Math.max(top, Math.ceil((Math.max(entry.actualTotal, entry.bomTotal) - 0.00001) / 5) * 5), 100);
  const summary = selection.dates.length ? " · " + unitsCovered + " of " + groups.size + " units with actuals" : "";
  byId("selection-summary").textContent = selection.text + summary;
  byId("figure-key").hidden = !entries.length;
  byId("scale-label").textContent = "Shared scale · " + yieldLabel(0) + "–" + yieldLabel(scale);
  const panels = [...groups].map(([unit, group]) => {
    const slates = [...group.values()].sort((a, b) => b.feed - a.feed || a.slate.localeCompare(b.slate));
    return makeUnit(unit, slates, scale, selection, state);
  });
  byId("units").replaceChildren(...panels);
  const chosenDay = byId("day").value;
  byId("previous").disabled = !state.dates.some((day) => day < chosenDay);
  byId("next").disabled = !state.dates.some((day) => day > chosenDay);
}

function updateMode(state, mode) {
  state.mode = mode;
  for (const button of document.querySelectorAll("[data-mode]")) {
    button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
  }
  for (const layout of ["day", "month", "year", "range", "pick"]) byId(layout + "-controls").hidden = layout !== mode;
  if (mode === "pick") renderCalendar(state);
  renderBoard(state);
}

function setupGlossary(state) {
  const fileInput = byId("glossary-file");
  const importer = byId("import-glossary");
  const reset = byId("reset-glossary");
  const storageKey = "bom-explorer-glossary";
  const legacyNamesKey = "bom-explorer-product-glossary";
  const codes = new Set();
  const modes = new Set();
  for (const blocks of Object.values(dataset.days)) {
    for (const block of blocks) {
      modes.add(modeRateKey(block.unit, block.slate, block.basis));
      for (const code of [block.slate, block.basis, ...block.components.map(([component]) => component)]) {
        codes.add(code.toLowerCase());
      }
    }
  }
  const knownNames = (names) => new Map([...names].filter(([code, label]) => codes.has(code) && typeof label === "string" && label.trim()));
  const knownRates = (rates) => new Map([...rates].filter(([mode, value]) => modes.has(mode) && Number.isFinite(value) && value > 0));
  const referenceRates = knownRates(new Map((dataset.referenceRates ?? []).map(([unit, slate, basis, rate]) => [modeRateKey(unit, slate, basis), rate])));
  let importedRates = new Map();
  const applyRates = () => {
    state.modeRates = new Map([...referenceRates, ...importedRates]);
  };
  const applied = () => countLabel(state.names.size, "short name") + " and " + countLabel(state.modeRates.size, "reference rate") + " applied";
  const status = (message) => {
    byId("glossary-result").hidden = !message;
    byId("glossary-status").textContent = message;
    reset.hidden = !state.names.size && !importedRates.size;
  };
  const persist = () => {
    try {
      localStorage.setItem(storageKey, JSON.stringify({ names: [...state.names], modeRates: [...importedRates] }));
      return true;
    } catch {
      return false;
    }
  };
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    state.names = knownNames(new Map(saved?.names ?? JSON.parse(localStorage.getItem(legacyNamesKey) ?? "[]")));
    importedRates = knownRates(new Map(saved?.modeRates ?? []));
  } catch {
    state.names = new Map();
  }
  applyRates();
  if (state.names.size || importedRates.size) status(applied());

  importer.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async () => {
    const [file] = fileInput.files;
    fileInput.value = "";
    if (!file) return;
    importer.disabled = reset.disabled = true;
    try {
      const { names, rates } = await readGlossary(file);
      state.names = knownNames(names);
      if (rates !== null) importedRates = knownRates(rates);
      applyRates();
      const saved = persist();
      const skippedCodes = names.size - state.names.size;
      const skippedModes = rates === null ? 0 : rates.size - importedRates.size;
      const message = applied()
        + (skippedCodes ? " · " + countLabel(skippedCodes, "code") + " outside this extract" : "")
        + (skippedModes ? " · " + countLabel(skippedModes, "mode") + " outside this extract" : "")
        + (saved ? "" : " · This tab only");
      status(message);
      renderBoard(state);
    } catch (error) {
      status(error.message || "The glossary workbook could not be opened.");
    } finally {
      importer.disabled = reset.disabled = false;
    }
  });
  reset.addEventListener("click", () => {
    state.names = new Map();
    importedRates = new Map();
    applyRates();
    persist();
    status("");
    importer.focus();
    renderBoard(state);
  });
}

function initialize() {
  const dates = Object.keys(dataset.days).sort();
  const earliest = dates[0];
  const latest = dates.at(-1);
  const state = { mode: "day", dates, available: new Set(dates), picked: new Set([latest]), slates: new Map() };
  const dayInput = byId("day");
  for (const input of [dayInput, byId("from"), byId("to")]) {
    input.min = earliest;
    input.max = latest;
    input.value = latest;
    input.addEventListener("change", () => renderBoard(state));
  }
  const today = reportingToday();
  if (today > dayInput.max) dayInput.max = today;
  byId("show-bom").addEventListener("change", () => renderBoard(state));
  byId("show-products").addEventListener("change", () => renderBoard(state));
  byId("show-total-qty").addEventListener("change", () => renderBoard(state));
  setupGlossary(state);
  for (const button of document.querySelectorAll("[data-mode]")) {
    button.addEventListener("click", () => updateMode(state, button.dataset.mode));
  }
  byId("latest").addEventListener("click", () => {
    byId("day").value = latest;
    updateMode(state, "day");
  });
  byId("today").addEventListener("click", () => {
    const date = reportingToday();
    if (date > dayInput.max) dayInput.max = date;
    dayInput.value = date;
    updateMode(state, "day");
  });
  byId("previous").addEventListener("click", () => {
    const last = dates.findLast((day) => day < byId("day").value);
    if (last) byId("day").value = last;
    renderBoard(state);
  });
  byId("next").addEventListener("click", () => {
    const next = dates.find((day) => day > byId("day").value);
    if (next) byId("day").value = next;
    renderBoard(state);
  });
  const months = new Map();
  for (const day of dates) {
    const month = day.slice(0, 7);
    months.set(month, (months.get(month) ?? 0) + 1);
  }
  const sourceList = node("ul");
  for (const [month, count] of months) {
    const label = monthFormat.format(getDate(month + "-01"));
    const option = node("option", "", label);
    option.value = month;
    byId("month").append(option);
    byId("report-month").append(option.cloneNode(true));
    sourceList.append(node("li", "", [label, countLabel(count, "day") + " with actuals", dataset.sources[month]].filter(Boolean).join(" · ")));
  }
  for (const year of new Set(dates.map((day) => day.slice(0, 4)))) {
    const option = node("option", "", year);
    option.value = year;
    byId("report-year").append(option);
  }
  byId("report-month").value = latest.slice(0, 7);
  byId("report-year").value = latest.slice(0, 4);
  byId("report-month").addEventListener("change", () => renderBoard(state));
  byId("report-year").addEventListener("change", () => renderBoard(state));
  byId("month").value = latest.slice(0, 7);
  byId("month").addEventListener("change", () => renderCalendar(state));
  byId("calendar-days").addEventListener("click", (event) => {
    const button = event.target.closest("[data-date]");
    if (!button || button.disabled) return;
    const day = button.dataset.date;
    if (state.picked.has(day)) state.picked.delete(day);
    else state.picked.add(day);
    renderCalendar(state);
    byId("calendar-days").querySelector('[data-date="' + day + '"]').focus();
    renderBoard(state);
  });
  byId("chosen-dates").addEventListener("click", (event) => {
    const chip = event.target.closest("[data-date]");
    if (!chip) return;
    const next = chip.nextElementSibling ?? chip.previousElementSibling;
    state.picked.delete(chip.dataset.date);
    renderCalendar(state);
    const fallback = byId("month");
    const focus = next ? byId("chosen-dates").querySelector('[data-date="' + next.dataset.date + '"]') : fallback;
    (focus ?? fallback).focus();
    renderBoard(state);
  });
  byId("clear").addEventListener("click", () => {
    state.picked.clear();
    renderCalendar(state);
    byId("month").focus();
    renderBoard(state);
  });
  byId("coverage-range").textContent = countLabel(dates.length, "day") + " with actuals · " + shortDate.formatRange(getDate(earliest), getDate(latest));
  byId("source-list").append(sourceList);
  byId("open-source").addEventListener("click", () => byId("source-dialog").showModal());
  renderBoard(state);
}

if (dataset?.units?.length && Object.keys(dataset.days).length) {
  initialize();
} else {
  byId("selection-summary").textContent = "The actual-yield data could not be loaded.";
}
