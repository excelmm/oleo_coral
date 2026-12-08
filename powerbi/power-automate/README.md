# Refresh BoM Explorer from SharePoint

The cloud flow reads the monthly workbooks directly from `Databases/Daily BOM/<year>` on the main SharePoint site. It writes the three generated Excel tables that accompany BoM Explorer to a separate staging workbook, then updates the final workbook that Power BI reads.

## Prepare SharePoint and Excel

Keep the monthly workbooks in their existing year folders under **Daily BOM**. Create **BoM Processing** inside **Daily BOM**, alongside the source year folders. Put each year's staging and final workbooks under **BoM Processing**.

```text
Main site/
└── Databases/
    └── Daily BOM/
        ├── 2026/                           Monthly source .xlsx files for 2026
        └── BoM Processing/
            └── 2026/
                ├── Staging/
                │   └── BoM Yield Data.xlsx Working copy and source of the reference tables
                └── BoM Yield Data.xlsx     Workbook Power BI reads for 2026
```

1. Keep one workbook per reporting month directly in the selected year folder, such as `Databases/Daily BOM/2026`. Each run rebuilds the year's output from these files. If the year folder has other Excel files, add a filename filter for the monthly workbooks in step 2 of the flow.
2. Upload a copy of your prepared `BoM Yield Data.xlsx` to `Staging`. For a new setup, use the [synthetic template](../BoM%20Yield%20Data.sample.xlsx), save it as `BoM Yield Data.xlsx`, and update the product glossary and mode run rates for your data. The writer expects the named Excel tables `Actuals`, `SourceCoverage`, `SourceIssues`, `ProductGlossary`, and `ModeRunRates`. To verify the staging copy, click inside the table on the **All months** sheet and check that the **Table Name** is `Actuals`. Upload a second copy to the final location if there is no final workbook yet. If you already maintain updated glossary or run-rate entries in the final workbook, copy that workbook to `Staging` and maintain the reference tables there for subsequent runs.
3. Open a workbook in Excel for the web. Under **Automate → New Script → Create in Code Editor**, save [Extract-BoM-Month.ts](Extract-BoM-Month.ts) as **Extract BoM Month** and [Write-BoM-Workbook.ts](Write-BoM-Workbook.ts) as **Write BoM Workbook**. Paste each complete script into its own script editor. The **Run script** action uses scripts saved to your OneDrive for Business. For team-owned scripts, save them to a SharePoint library and use **Run script from SharePoint library**.

The Microsoft 365 account connected to the flow needs write access to the input workbooks and both target copies. Office Scripts must be available in Excel for that account. [Microsoft's Office Scripts setup](https://learn.microsoft.com/en-us/office/dev/scripts/develop/power-automate-integration) · [Excel connector requirements](https://learn.microsoft.com/en-us/connectors/excelonlinebusiness/)

## Build the cloud flow

In Power Automate, create an **Instant cloud flow** with **Manually trigger a flow**. Run a single instance at a time. The flow uses one staging workbook and replaces the live workbook after a successful build. If the trigger exposes **Concurrency control**, set its degree of parallelism to **1**.

The example uses the **main site** and the **Databases** library for every file. If you store either output workbook in a different site or library, select that location in the actions that use it. For a different year, use the corresponding source, staging, and final paths and set `reportingYear` in step 4a.

| Step | Action | Settings |
| --- | --- | --- |
| 1 | **SharePoint → Get files (properties only)** | Set **Limit Entries to Folder** to `Databases/Daily BOM/2026` using the folder picker and **Include Nested Items** to **No**. |
| 2 | **Data Operation → Filter array** | Set **From** to **value** from step 1. Use the filter expression below. |
| 3 | **Variables → Initialize variable** | Set **Name** to `MonthlyExtracts`, **Type** to **Array**, and **Value** to the expression `json('[]')`. |
| 4 | **Control → Apply to each** | Use **Body** from **Filter array**. Keep loop concurrency off so appends to the array run in sequence. Add the two actions below inside the loop. |
| 4a | **Excel Online (Business) → Run script** | In **File**, select **Enter custom value**, open **fx**, and enter `item()?['{Identifier}']`. Select **Extract BoM Month**. In `fileName`, use **fx** to enter `item()?['{FilenameWithExtension}']`. Set `reportingYear` to `2026`. |
| 4b | **Variables → Append to array variable** | Append the extraction script's **result** to `MonthlyExtracts`. |
| 5 | **Excel Online (Business) → Run script** | Outside the loop, choose `Daily BOM/BoM Processing/2026/Staging/BoM Yield Data.xlsx` within the **Databases** library and select **Write BoM Workbook**. For `extractsJson` use the expression `string(variables('MonthlyExtracts'))`. |
| 6 | **SharePoint → Get file content using path** | Select `Databases/Daily BOM/BoM Processing/2026/Staging/BoM Yield Data.xlsx`. |
| 7 | **SharePoint → Get file metadata using path** | Select `Databases/Daily BOM/BoM Processing/2026/BoM Yield Data.xlsx`. |
| 8 | **SharePoint → Update file** | Use the same site as step 7. Set **File Identifier** to the final workbook's **Id** from step 7 and **File Content** to **File Content** from step 6. Keep the default **is successful** run-after behavior throughout. |

**Filter array** advanced-mode expression

The filter skips folders, temporary Excel files, and any old copy of `BoM Yield Data.xlsx` in the source folder.

```text
@and(
  equals(item()?['{IsFolder}'], false),
  endsWith(toLower(coalesce(item()?['{FilenameWithExtension}'], '')), '.xlsx'),
  not(startsWith(coalesce(item()?['{FilenameWithExtension}'], ''), '~$')),
  not(equals(toLower(coalesce(item()?['{FilenameWithExtension}'], '')), 'bom yield data.xlsx'))
)
```

**Run script** and **Append to array variable** should both sit directly inside the same **Apply to each**, which loops over the filtered files. The two `item()` expressions use the current file. If the designer adds an inner **For each** after you select a field from **Get files (properties only)**, recreate the two actions directly inside the original loop using the **fx** expressions in step 4a, then delete the extra loop.

The `reportingYear` field supplies the year for filenames that omit it. For filenames that include a year, such as `BoM 2027-01.xlsx`, place the file in the matching year folder. The script recognises the current English and Indonesian month labels. Save formula changes in Excel before running the flow.

If **Run script** reports throttling, add a **Delay** of four seconds after **Append to array variable** inside the loop. This spaces out the extraction calls and the final writer call. [Excel connector limits](https://learn.microsoft.com/en-us/connectors/excelonlinebusiness/)

## Verify and schedule

1. Run the flow manually. Open the writer action's result and check the month, actual-row, and issue-row counts. Open the live workbook and review **Run summary** and **Source issues**. Invalid blocks are recorded in **Source issues**. Blocks with a balance warning use the reported basis.
2. In Power BI, set `SharePointSiteUrl` to the site hosting the final workbook, `SharePointFolder` to its library and folder path (for example, `Databases/Daily BOM/BoM Processing/2026`), and `WorkbookName` to `BoM Yield Data.xlsx`. Run **Refresh now** and check the latest reporting dates in BoM Explorer.
3. After the test succeeds, use the same actions in a scheduled cloud flow if you want automatic updates. Run it after the source workbooks are typically saved, with trigger concurrency set to **1**. Disable the manual flow if the two would write to the same staging workbook at the same time. Keep Power BI's refresh scheduled after the workbook update, or add **Power BI → Refresh a dataset** after step 8 if the workspace and semantic model are available in that connector.

[SharePoint folder filtering](https://learn.microsoft.com/en-us/sharepoint/dev/business-apps/power-automate/guidance/working-with-get-items-and-get-files) · [Office Script inputs and results](https://learn.microsoft.com/en-us/office/dev/scripts/develop/power-automate-parameters-returns) · [Power BI refresh action](https://learn.microsoft.com/en-us/connectors/powerbi/#refresh-a-dataset)
