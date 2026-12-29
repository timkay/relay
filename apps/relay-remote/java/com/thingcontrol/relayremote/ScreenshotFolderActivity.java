package com.thingcontrol.relayremote;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.DocumentsContract;

/** A read-only, persistent grant to the screenshot folder explicitly chosen by the user. */
public final class ScreenshotFolderActivity extends Activity {
    private static final int CHOOSE_FOLDER = 1;
    private static boolean directory(Context context, Uri tree) {
        if (!"content".equals(tree.getScheme()) || !DocumentsContract.isTreeUri(tree)) return false;
        String id = DocumentsContract.getTreeDocumentId(tree);
        if ("com.android.externalstorage.documents".equals(tree.getAuthority())) {
            int separator = id.indexOf(':');
            if (separator < 0 || id.substring(separator + 1).replace("/", "").isEmpty()) return false;
        }
        if ("com.android.providers.downloads.documents".equals(tree.getAuthority()) &&
                ("downloads".equals(id) || "msd:0".equals(id))) return false;
        Uri document = DocumentsContract.buildDocumentUriUsingTree(tree, id);
        try (Cursor cursor = context.getContentResolver().query(document,
                new String[]{DocumentsContract.Document.COLUMN_MIME_TYPE}, null, null, null)) {
            return cursor != null && cursor.moveToFirst() &&
                    DocumentsContract.Document.MIME_TYPE_DIR.equals(cursor.getString(0));
        }
    }
    public static boolean hasAccess(Context context) {
        String value = context.getSharedPreferences("host", MODE_PRIVATE).getString("screenshotFolder", null);
        if (value == null) return false;
        try {
            Uri tree = Uri.parse(value);
            for (UriPermission permission : context.getContentResolver().getPersistedUriPermissions())
                if (permission.isReadPermission() && tree.equals(permission.getUri())) return directory(context, tree);
        } catch (Exception invalidOrRevoked) { return false; }
        return false;
    }
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        if (state != null) return;
        if (getIntent().getBooleanExtra("settings-only", false)) {
            try { openSettings(this); }
            catch (Exception error) { HostState.INSTANCE.update("Could not open Settings: " + error.getMessage()); }
            finally { finish(); }
            return;
        }
        if (hasAccess(this)) {
            try { beginPairing(); }
            catch (Exception error) { HostState.INSTANCE.update("Could not open setup: " + error.getMessage()); }
            finally { finish(); }
            return;
        }
        Intent choose = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION |
                        Intent.FLAG_GRANT_PREFIX_URI_PERMISSION)
                .putExtra(DocumentsContract.EXTRA_INITIAL_URI,
                        DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", "primary:Pictures/Screenshots"));
        try { startActivityForResult(choose, CHOOSE_FOLDER); }
        catch (Exception unavailable) {
            HostState.INSTANCE.update("The screenshot folder picker is unavailable.");
            finish();
        }
    }
    @Override public void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != CHOOSE_FOLDER) return;
        try {
            if (result != RESULT_OK || data == null || data.getData() == null) return;
            Uri tree = data.getData();
            if ((data.getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION) == 0 || !directory(this, tree))
                throw new IllegalArgumentException("Choose the Screenshots folder, not a storage root.");
            getContentResolver().takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            SharedPreferences preferences = getSharedPreferences("host", MODE_PRIVATE);
            String old = preferences.getString("screenshotFolder", null);
            preferences.edit().putString("screenshotFolder", tree.toString()).apply();
            if (old != null && !old.equals(tree.toString())) {
                try { getContentResolver().releasePersistableUriPermission(Uri.parse(old), Intent.FLAG_GRANT_READ_URI_PERMISSION); }
                catch (SecurityException alreadyRevoked) { /* The old grant is no longer held. */ }
            }
            beginPairing();
        } catch (Exception error) {
            HostState.INSTANCE.update("Could not use that screenshot folder. Choose a readable folder inside storage.");
        } finally { finish(); }
    }
    private void beginPairing() {
        startForegroundService(new Intent(this, HostService.class).setAction("arm-folder"));
        openSettings(this);
    }
    public static void openSettings(Context context) {
        Intent wireless = new Intent("android.settings.WIRELESS_DEBUGGING_SETTINGS")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (wireless.resolveActivity(context.getPackageManager()) != null) {
            try { context.startActivity(wireless); return; }
            catch (android.content.ActivityNotFoundException removed) {
                // The Settings package may change between resolution and launch.
            }
        }
        context.startActivity(new Intent("android.settings.APPLICATION_DEVELOPMENT_SETTINGS")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    }
}
