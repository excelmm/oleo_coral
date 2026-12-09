# BoM Explorer

BoM Explorer turns monthly bill-of-materials workbooks into daily production and yield reports. The project includes a Power BI report, a Python extractor, a browser dashboard, and Office Scripts for a SharePoint-based Power Automate flow.

## Power BI

Open [BoM Explorer.pbip](powerbi/BoM%20Explorer.pbip) in Power BI Desktop. The GitHub version includes a small synthetic dataset. Refresh the model to load it.

**Main Overview** summarizes output, residue, run rates, and BoM exceptions for a single day, selected dates, a date range, or all dates. Exceptions are evaluated per run. Select a flagged run or a segment of the output mix to see its product yields.

Set the optional `Output category` column in `ProductGlossary` to `Main products`, `Intermediates`, or `By-products`. Other products stay unclassified. The overview identifies residue using the short names `Mixed Acid Oil Liquid` and `Mixed Acid Oil Solid`.

To use your own data, upload a workbook using the [sample workbook schema](powerbi/BoM%20Yield%20Data.sample.xlsx). In Power BI Desktop, use **Transform data → Edit parameters** and set:

| Parameter | Value |
| --- | --- |
| `SharePointSiteUrl` | The SharePoint site that hosts the final workbook |
| `SharePointFolder` | The document library and folder path, such as `Documents/BoM/BoM Processing` |
| `WorkbookName` | The final workbook's filename, normally `BoM Yield Data.xlsx` |

Apply the changes, refresh, and publish to your Power BI workspace. In the Power BI service, sign in to the SharePoint source and test the semantic model's refresh.

## Extract monthly workbooks

The extractor needs Python 3.10 or later and `openpyxl`. Put source workbooks in `inputs/` and create an `outputs/` directory for extracts.

```shell
python -m pip install openpyxl
python parse_bom_yields.py "inputs/BoM October 2026.xlsx" --month 2026-10 --output "outputs/daily-yields.csv"
```

Use [the Power Automate setup guide](powerbi/power-automate/README.md) to rebuild one workbook from the monthly SharePoint files across all years. Power BI reads the final workbook after the flow updates it.

## Run the browser dashboard

Build its data bundle from a validated daily CSV and the matching monthly source directory. Supply an optional glossary workbook with `--glossary` if it includes mode run rates.

```shell
python sites/bom-explorer/build_bom_data.py --extract "outputs/daily-yields.csv" --inputs "inputs" --year 2026
python -m http.server 8000 --bind 127.0.0.1 --directory sites/bom-explorer/dist
```

Open `http://127.0.0.1:8000`. The browser downloads the generated data bundle, so use an appropriate audience when hosting a build containing production data.

## Repository contents

Source control includes report definitions, scripts, documentation, and the synthetic workbook. Local input workbooks, generated extracts, Power BI caches, the generated browser data bundle, flow exports, and local hosting settings are excluded.
