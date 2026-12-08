# Refresh BoM Explorer from SharePoint

The cloud flow reads the monthly workbooks in every `Databases/Daily BOM/<year>` folder on the main SharePoint site. It builds one staging workbook containing all years, then updates the single final workbook that Power BI reads.

## Prepare SharePoint and Excel

Keep the monthly workbooks in their existing year folders under **Daily BOM**. Put the staging and final workbooks directly under **BoM Processing** as shown below. For an existing setup, copy both workbooks from the former year-specific locations to these shared locations before changing the flow.

```text
Main site/
└── Databases/
    └── Daily BOM/
        ├── 2025/                       Monthly source .xlsx files for 2025
        ├── 2026/                       Monthly source .xlsx files for 2026
        └── BoM Processing/
            ├── Staging/
            │   └── BoM Yield Data.xlsx Working copy for all years
            └── BoM Yield Data.xlsx     Final workbook Power BI reads
```

1. Keep one workbook per reporting month directly in its year folder, such as `Databases/Daily BOM/2026`. Each run rebuilds the combined output from all year folders. If a year folder has other Excel files, add a filename filter for the monthly workbooks in step 2.
2. Upload a copy of your prepared `BoM Yield Data.xlsx` to `Staging`. For a new setup, use the [synthetic template](../BoM%20Yield%20Data.sample.xlsx), save it as `BoM Yield Data.xlsx`, and update the product glossary and mode run rates for your data. The writer expects the named Excel tables `Actuals`, `SourceCoverage`, `SourceIssues`, `ProductGlossary`, and `ModeRunRates`. To verify the staging copy, click inside the table on the **All months** sheet and check that the **Table Name** is `Actuals`. Upload a second copy to the final location if there is no final workbook yet. If you already maintain updated glossary or run-rate entries in the final workbook, copy that workbook to `Staging` and maintain the reference tables there for subsequent runs.
3. Open a workbook in Excel for the web. Under **Automate → New Script → Create in Code Editor**, save [Extract-BoM-Month.ts](Extract-BoM-Month.ts) as **Extract BoM Month** and [Write-BoM-Workbook.ts](Write-BoM-Workbook.ts) as **Write BoM Workbook**. If you already have the scripts, paste the updated contents into their existing editors. The extractor recognises numeric day tabs with spacing or a trailing comma, preserves the original label for auditing, and logs empty day tabs. The **Run script** action uses scripts saved to your OneDrive for Business. For team-owned scripts, save them to a SharePoint library and use **Run script from SharePoint library**.

The Microsoft 365 account connected to the flow needs write access to the input workbooks and both target copies. Office Scripts must be available in Excel for that account. [Microsoft's Office Scripts setup](https://learn.microsoft.com/en-us/office/dev/scripts/develop/power-automate-integration) · [Excel connector requirements](https://learn.microsoft.com/en-us/connectors/excelonlinebusiness/)

## Build the cloud flow

In Power Automate, create an **Instant cloud flow** with **Manually trigger a flow**. Run a single instance at a time. The flow uses one staging workbook and replaces the live workbook after a successful build. If the trigger exposes **Concurrency control**, set its degree of parallelism to **1**.

The example uses the **main site** and the **Databases** library for every file. If you store either output workbook in a different site or library, select that location in the actions that use it. In an existing flow, update steps 1, 2, 4a, 5, 6, and 7. The year is taken from each file's folder, so adding another year folder needs no extra loop.

| Step | Action | Settings |
| --- | --- | --- |
| 1 | **SharePoint → Get files (properties only)** | Set **Limit Entries to Folder** to `Databases/Daily BOM` and **Include Nested Items** to **Yes**. Enable pagination if the folder tree exceeds the action's item limit. |
| 2 | **Data Operation → Filter array** | Set **From** to **value** from step 1. Use the filter expression below. |
| 3 | **Variables → Initialize variable** | Set **Name** to `MonthlyExtracts`, **Type** to **Array**, and **Value** to the expression `json('[]')`. |
| 4 | **Control → Apply to each** | Use **Body** from **Filter array**. Keep loop concurrency off so appends to the array run in sequence. Add the two actions below inside the loop. |
| 4a | **Excel Online (Business) → Run script** | In **File**, select **Enter custom value**, open **fx**, and enter `item()?['{Identifier}']`. Select **Extract BoM Month**. In `fileName`, use **fx** to enter `item()?['{FilenameWithExtension}']`. In `reportingYear`, use the expression below. |
| 4b | **Variables → Append to array variable** | Append the extraction script's **result** to `MonthlyExtracts`. |
| 5 | **Excel Online (Business) → Run script** | Outside the loop, choose `Daily BOM/BoM Processing/Staging/BoM Yield Data.xlsx` within the **Databases** library and select **Write BoM Workbook**. For `extractsJson` use the expression `string(variables('MonthlyExtracts'))`. |
| 6 | **SharePoint → Get file content using path** | Select `Databases/Daily BOM/BoM Processing/Staging/BoM Yield Data.xlsx`. |
| 7 | **SharePoint → Get file metadata using path** | Select `Databases/Daily BOM/BoM Processing/BoM Yield Data.xlsx`. |
| 8 | **SharePoint → Update file** | Use the same site as step 7. Set **File Identifier** to the final workbook's **Id** from step 7 and **File Content** to **File Content** from step 6. Keep the default **is successful** run-after behavior throughout. |

**Filter array** advanced-mode expression

The filter keeps Excel files directly inside four-digit year folders. It skips the processing folder, temporary files, and any old copy of `BoM Yield Data.xlsx`.

```text
@and(
  equals(item()?['{IsFolder}'], false),
  endsWith(toLower(coalesce(item()?['{FilenameWithExtension}'], '')), '.xlsx'),
  not(startsWith(coalesce(item()?['{FilenameWithExtension}'], ''), '~$')),
  not(equals(toLower(coalesce(item()?['{FilenameWithExtension}'], '')), 'bom yield data.xlsx')),
  equals(length(split(last(split(replace(toLower(coalesce(item()?['{FullPath}'], '')), '%20', ' '), 'databases/daily bom/')), '/')), 2),
  equals(length(first(split(last(split(replace(toLower(coalesce(item()?['{FullPath}'], '')), '%20', ' '), 'databases/daily bom/')), '/'))), 4),
  isInt(first(split(last(split(replace(toLower(coalesce(item()?['{FullPath}'], '')), '%20', ' '), 'databases/daily bom/')), '/')))
)
```

**reportingYear** expression for step 4a

```text
int(first(split(last(split(replace(toLower(item()?['{FullPath}']), '%20', ' '), 'databases/daily bom/')), '/')))
```

For example, a SharePoint **Full Path** of `Databases/Daily BOM/2025/BOM NOVEMBER.xlsx` yields `2025`. If your library uses a different URL path, adjust the `databases/daily bom/` segment in both expressions to match the **Full Path** in the output of **Get files (properties only)**.

**Run script** and **Append to array variable** should both sit directly inside the same **Apply to each**, which loops over the filtered files. The `item()` expressions use the current file. If the designer adds an inner **For each** after you select a field from **Get files (properties only)**, recreate the two actions directly inside the original loop using the **fx** expressions in step 4a, then delete the extra loop.

The `reportingYear` field supplies the year for filenames that omit it. For filenames that include a year, such as `BoM 2027-01.xlsx`, place the file in the matching year folder. The script recognises the current English and Indonesian month labels. Save formula changes in Excel before running the flow.

If **Run script** reports throttling, add a **Delay** of four seconds after **Append to array variable** inside the loop. This spaces out the extraction calls and the final writer call. [Excel connector limits](https://learn.microsoft.com/en-us/connectors/excelonlinebusiness/)

## Verify and schedule

1. Run the flow manually. Open the writer action's result and check the month, actual-row, and issue-row counts. Open the live workbook and review **Run summary** and **Source issues**. Invalid blocks are recorded in **Source issues**. Blocks with a balance warning use the reported basis.
2. After the flow builds the combined workbook, set Power BI's `SharePointFolder` to `Databases/Daily BOM/BoM Processing`. Use the same `SharePointSiteUrl` and `WorkbookName` of `BoM Yield Data.xlsx`. Run **Refresh now** and check that the reporting dates cover the earliest and latest years represented in the source files.
3. After the test succeeds, use the same actions in a scheduled cloud flow if you want automatic updates. Run it after the source workbooks are typically saved, with trigger concurrency set to **1**. Disable the manual flow if the two would write to the same staging workbook at the same time. Keep Power BI's refresh scheduled after the workbook update, or add **Power BI → Refresh a dataset** after step 8 if the workspace and semantic model are available in that connector.

[SharePoint folder filtering](https://learn.microsoft.com/en-us/sharepoint/dev/business-apps/power-automate/guidance/working-with-get-items-and-get-files) · [Office Script inputs and results](https://learn.microsoft.com/en-us/office/dev/scripts/develop/power-automate-parameters-returns) · [Power BI refresh action](https://learn.microsoft.com/en-us/connectors/powerbi/#refresh-a-dataset)
