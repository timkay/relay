package com.thingcontrol.relayremote;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;

/** Receive an explicitly shared image without opening the host UI over Settings. */
public final class ShareScreenshotActivity extends Activity {
    private static final int MAX_IMAGE_BYTES = 8 * 1024 * 1024;
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        File image = null;
        try {
            Intent shared = getIntent();
            String type = shared.getType();
            if (!Intent.ACTION_SEND.equals(shared.getAction()) || type == null || !type.startsWith("image/"))
                throw new IllegalArgumentException("Share a screenshot image.");
            Uri uri = shared.getParcelableExtra(Intent.EXTRA_STREAM);
            if (uri == null || !"content".equals(uri.getScheme()))
                throw new IllegalArgumentException("The screenshot must be shared by a content provider.");
            image = File.createTempFile("pairing-screenshot-", ".image", getCacheDir());
            try (InputStream source = getContentResolver().openInputStream(uri);
                 FileOutputStream destination = new FileOutputStream(image)) {
                if (source == null) throw new IllegalArgumentException("The shared screenshot is unavailable.");
                byte[] buffer = new byte[16384];
                int total = 0, count;
                while ((count = source.read(buffer)) != -1) {
                    total += count;
                    if (total > MAX_IMAGE_BYTES) throw new IllegalArgumentException("Screenshot exceeds 8 MiB.");
                    destination.write(buffer, 0, count);
                }
                if (total == 0) throw new IllegalArgumentException("The screenshot is empty.");
            }
            Intent handoff = new Intent(this, HostService.class).setAction("screenshot")
                    .putExtra("screenshot-path", image.getAbsolutePath());
            startForegroundService(handoff);
            final File temporaryImage = image;
            new Handler(Looper.getMainLooper()).postDelayed(() -> temporaryImage.delete(), 60000);
        } catch (Exception error) {
            if (image != null) image.delete();
            // The image and any pairing code it contains never enter logs.
            HostState.INSTANCE.update("Screenshot sharing failed: " + error.getClass().getSimpleName());
        } finally {
            finish();
        }
    }
}
