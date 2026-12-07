/**
 * PSM sheet → portal: tells the portal to check at once when someone edits this spreadsheet.
 * It only SENDS a signal. It never reads or changes any cell.
 *
 * Setup (once, in the PSM sheet that holds the task tab and the "Edge Team drill down" tab):
 *   1. Extensions → Apps Script → paste this file → set PORTAL_URL and HOOK_SECRET below → Save.
 *   2. Run the function  installTriggers  once (choose it in the toolbar → Run) and approve the permissions.
 * To stop it: Apps Script → Triggers (clock icon) → delete the two triggers.
 */
var PORTAL_URL = 'https://nxtwavepsmdashboard.vercel.app';   // no trailing slash
var HOOK_SECRET = 'PASTE_SHEET_HOOK_SECRET_HERE';
var WATCH_TABS = [];  // [] = every tab of this spreadsheet; or e.g. ['Sheet1', 'Edge Team drill down']

function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['notifyPortal'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  var ss = SpreadsheetApp.getActive();
  ScriptApp.newTrigger('notifyPortal').forSpreadsheet(ss).onEdit().create();
  ScriptApp.newTrigger('notifyPortal').forSpreadsheet(ss).onChange().create();   // inserted rows, pasted blocks
}

function notifyPortal(e) {
  try {
    if (WATCH_TABS.length && e && e.range) {
      if (WATCH_TABS.indexOf(e.range.getSheet().getName()) < 0) return;
    }
    UrlFetchApp.fetch(PORTAL_URL + '/api/hooks/sheet-changed', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + HOOK_SECRET },
      payload: '{}',
      muteHttpExceptions: true
    });
  } catch (err) { /* the portal's 1-minute timer still catches the change */ }
}
