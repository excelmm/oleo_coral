"use strict";

function reportingPeriod(mode, value, available) {
  const daily = mode === "month";
  const [year, month] = value.split("-").map(Number);
  const length = daily ? new Date(Date.UTC(year, month, 0)).getUTCDate() : 12;
  const title = daily ? monthFormat.format(getDate(value + "-01")) : value;
  const monthAbbrev = dateFormat({ month: "short" });
  const intervals = Array.from({ length }, (_, index) => {
    const number = index + 1;
    const key = value + "-" + String(number).padStart(2, "0");
    if (daily) {
      const showTick = number === 1 || number === length || number % 5 === 0 && length - number >= 3;
      return { tick: showTick ? String(number) : "", label: longDate.format(getDate(key)), dates: available.has(key) ? [key] : [] };
    }
    const start = getDate(key + "-01");
    return { tick: monthAbbrev.format(start), label: monthFormat.format(start), dates: [] };
  });
  if (!daily) {
    for (const day of available) {
      if (day.startsWith(value + "-")) intervals[Number(day.slice(5, 7)) - 1].dates.push(day);
    }
  }
  return { daily, title, intervals, dates: intervals.flatMap((interval) => interval.dates) };
}

function trendYieldScale(values, minimum = 0) {
  const maximum = values.reduce((top, value) => value ? Math.max(top, value.actual, value.bom ?? 0) : top, minimum) || 1;
  const interval = maximum / 4;
  const magnitude = 10 ** Math.floor(Math.log10(interval));
  const fittedStep = [1, 2, 2.5, 5, 10].find((size) => size >= interval / magnitude - 1e-10) * magnitude;
  const step = Math.max(0.1, fittedStep);
  const divisions = Math.max(1, Math.ceil(maximum / step - 1e-10));
  const ticks = Array.from({ length: divisions + 1 }, (_, index) => Number((index * step).toPrecision(12)));
  return { maximum: ticks.at(-1), ticks };
}

function trendChart(product, points, names, showTotalQty) {
  const name = productName(product.code, names);
  const code = product.code.toLowerCase();
  const values = points.map((point) => point.products?.get(code));
  const fittedScale = trendYieldScale(values);
  const chart = node("section", "trend-chart");
  chart.setAttribute("aria-label", "Yield trend for " + name);
  const heading = node("h3", "", name);
  if (name !== product.code) heading.title = product.code;
  const axis = node("div", "trend-axis");
  const plot = node("div", "trend-plot");
  const rules = node("div", "trend-rules");
  rules.setAttribute("aria-hidden", "true");
  const slots = node("div", "trend-slots");
  slots.style.setProperty("--trend-slots", points.length);
  const readout = node("output", "trend-readout");
  const buttons = [];
  const marksToScale = [];
  for (const [index, point] of points.entries()) {
    const result = values[index];
    const button = node("button", "trend-slot");
    button.type = "button";
    button.tabIndex = -1;
    const marks = node("span", "trend-marks");
    const description = [point.label];
    if (result) {
      description.push("Actual " + yieldLabel(result.actual), outputQuantityHeading(showTotalQty) + " " + outputQuantityText(result, showTotalQty));
      description.push(result.bom === null ? "BoM unavailable" : "BoM " + yieldLabel(result.bom));
      const bar = node("span", "trend-bar" + (result.actual === 0 ? " trend-zero" : ""));
      bar.style.setProperty("--trend-color", product.color);
      marks.append(bar);
      let reference;
      if (result.bom !== null) {
        reference = node("span", "trend-bom-marker");
        marks.append(reference);
      }
      marksToScale.push({ bar, reference, actual: result.actual, bom: result.bom });
    } else {
      description.push(point.products ? "Product not listed" : "No run");
    }
    button.title = description.join(" · ");
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-pressed", "false");
    button.append(marks, node("span", "trend-date-tick", point.tick));
    button.addEventListener("click", () => selectPoint(index));
    button.addEventListener("keydown", (event) => {
      let next;
      if (event.key === "ArrowLeft") next = Math.max(0, index - 1);
      else if (event.key === "ArrowRight") next = Math.min(points.length - 1, index + 1);
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = points.length - 1;
      else return;
      event.preventDefault();
      selectPoint(next);
      buttons[next].focus();
    });
    slots.append(button);
    buttons.push(button);
  }
  let selection;
  function selectPoint(index) {
    if (selection !== undefined) {
      buttons[selection].tabIndex = -1;
      buttons[selection].setAttribute("aria-pressed", "false");
    }
    selection = index;
    buttons[index].tabIndex = 0;
    buttons[index].setAttribute("aria-pressed", "true");
    readout.textContent = buttons[index].title;
  }
  selectPoint(Math.max(0, values.findLastIndex(Boolean)));

  plot.append(rules, slots);
  const graph = node("div", "trend-graph");
  graph.append(axis, plot);
  const scroll = node("div", "trend-scroll");
  scroll.append(graph);
  chart.append(heading, scroll, readout);

  function setScale(scale = fittedScale) {
    axis.replaceChildren();
    rules.replaceChildren();
    for (const percent of scale.ticks) {
      const bottom = percent / scale.maximum * 100 + "%";
      const tick = node("span", "trend-value-tick", yieldLabel(percent));
      const rule = node("i", "trend-rule" + (percent === 0 ? " trend-baseline" : ""));
      tick.style.bottom = rule.style.bottom = bottom;
      axis.append(tick);
      rules.append(rule);
    }
    for (const { bar, reference, actual, bom } of marksToScale) {
      bar.style.setProperty("--trend-share", actual / scale.maximum * 100 + "%");
      if (reference) reference.style.bottom = bom / scale.maximum * 100 + "%";
    }
  }
  return { chart, setScale };
}

function openUnitTrend(unit, slates, selected, period, { names, modeRates, showTotalQty }) {
  const dialog = byId("trend-dialog");
  const selector = byId("trend-slate");
  const scaleToggle = byId("trend-shared-scale");
  const timeline = period.intervals.map((interval) => ({
    ...interval,
    slates: groupByUnit(interval.dates).get(unit),
  }));
  const periodYields = timeline.flatMap((interval) => [...interval.slates.values()].flatMap((slate) => slate.components));
  const sharedScale = trendYieldScale(periodYields, 100);
  byId("trend-title").textContent = unit + " yield trends";
  byId("trend-period").textContent = period.title + (period.daily ? " · Daily yields" : " · Monthly yields");
  selector.replaceChildren(...slates.map((slate) => {
    const option = node("option", "", slateOptionName(slate, slates, names));
    option.value = slate.id;
    return option;
  }));
  selector.value = selected.id;
  let productCharts = [];
  const updateScale = () => {
    const scale = scaleToggle.checked ? sharedScale : undefined;
    byId("trend-scale-description").textContent = scale ? yieldLabel(0) + "–" + yieldLabel(scale.maximum) + " for all products" : "Scaled to each product";
    for (const productChart of productCharts) productChart.setScale(scale);
  };
  const render = () => {
    const slate = slates.find((item) => item.id === selector.value);
    const points = timeline.map(({ tick, label, slates: entries }) => {
      const entry = entries.get(slate.id);
      const products = entry ? new Map(entry.components.map((product) => [product.code.toLowerCase(), product])) : null;
      return { tick, label, products };
    });
    const reported = points.filter((point) => point.products).length;
    const coverage = reported + " of " + points.length + (period.daily ? " days" : " months") + " with runs";
    byId("trend-coverage").textContent = "Feed · " + productName(slate.basis, names) + " · " + coverage;
    showModeRate(byId("trend-mode-rate"), slate, modeRates);
    const charts = byId("trend-charts");
    charts.classList.toggle("daily-trends", period.daily);
    productCharts = slate.components.map((product) => trendChart(product, points, names, showTotalQty));
    charts.replaceChildren(...productCharts.map((item) => item.chart));
    updateScale();
    dialog.scrollTop = 0;
  };
  selector.onchange = render;
  scaleToggle.onchange = updateScale;
  render();
  dialog.showModal();
}
