package com.thingcontrol.relayremote;

import android.content.ContentResolver;
import android.content.Context;
import android.content.UriPermission;
import android.database.ContentObserver;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Handler;
import android.os.CancellationSignal;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.DocumentsContract;
import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

/** One two-minute observation of the explicitly chosen SAF folder. No gallery
 * permission, historical-image scan, image retention or original-file deletion. */
public final class ScreenshotFolderWatcher implements Closeable {
    private final ContentResolver resolver;
    private final Uri tree,children;
    private final Handler main=new Handler(Looper.getMainLooper());
    private final ExecutorService worker=Executors.newSingleThreadExecutor();
    private final CancellationSignal cancellation=new CancellationSignal();
    private final Set<String> baseline=new HashSet<>();
    private final Map<String,Pending> pending=new HashMap<>();
    private volatile boolean closed;
    private boolean polling;
    private long startedWall,deadline;
    private Consumer<Uri> screenshot;
    private Consumer<String> feedback;
    private final ContentObserver observer=new ContentObserver(main) {
        @Override public void onChange(boolean selfChange) { probe(); }
    };
    private final Runnable tick=new Runnable() {
        @Override public void run() {
            if (closed) return;
            if (SystemClock.elapsedRealtime()>=deadline) {
                close(); feedback.accept("No new screenshot was found within two minutes. Start pairing again."); return;
            }
            probe(); main.postDelayed(this,500);
        }
    };
    private final Runnable timeout=()-> {
        if (closed) return;
        close();feedback.accept("No new screenshot was found within two minutes. Start pairing again.");
    };
    private static final class Image {
        final String id,mime,name;
        final long modified,size;
        Image(String id,String mime,long modified,long size,String name) {
            this.id=id;this.mime=mime;this.modified=modified;this.size=size;this.name=name;
        }
    }
    private static final class Pending {
        final long modified,size,since;
        Pending(Image image) { modified=image.modified;size=image.size;since=SystemClock.elapsedRealtime(); }
    }
    public ScreenshotFolderWatcher(Context context,Uri tree) {
        resolver=context.getContentResolver(); this.tree=tree;
        children=DocumentsContract.buildChildDocumentsUriUsingTree(tree,DocumentsContract.getTreeDocumentId(tree));
    }
    public synchronized boolean arm(Consumer<Uri> screenshot,Consumer<String> feedback) {
        boolean granted=false;
        for (UriPermission permission:resolver.getPersistedUriPermissions())
            if (permission.getUri().equals(tree) && permission.isReadPermission()) granted=true;
        if (!granted) { close(); return false; }
        this.screenshot=screenshot;this.feedback=feedback;
        startedWall=System.currentTimeMillis();deadline=SystemClock.elapsedRealtime()+120000;
        main.postDelayed(timeout,120000);
        worker.execute(()-> {
            try {
                for (Image image:images()) baseline.add(image.id);
                main.post(()-> {
                    try { startObserving(); }
                    catch (RuntimeException error) { failed(); }
                });
            } catch (Exception error) { failed(); }
        });
        return true;
    }
    private synchronized void startObserving() {
        if (closed) return;
        resolver.registerContentObserver(children,true,observer);main.post(tick);
    }
    private List<Image> images() throws IOException {
        String[] projection={DocumentsContract.Document.COLUMN_DOCUMENT_ID,DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED,DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME};
        List<Image> result=new ArrayList<>();
        try (Cursor cursor=resolver.query(children,projection,null,null,null,cancellation)) {
            if (cursor==null) throw new IOException("Screenshot folder is unavailable");
            while (cursor.moveToNext()) result.add(new Image(cursor.getString(0),cursor.getString(1),cursor.getLong(2),cursor.getLong(3),cursor.getString(4)));
        }
        return result;
    }
    private synchronized void probe() {
        if (closed || polling) return;
        polling=true;
        worker.execute(()-> {
            try {
                for (Image image:images()) {
                    if (closed) return;
                    if (baseline.contains(image.id) || image.mime==null || !image.mime.startsWith("image/") ||
                        image.size<=0 || image.modified<startedWall-2000) continue;
                    Pending previous=pending.get(image.id);
                    if (previous==null || previous.size!=image.size || previous.modified!=image.modified) {
                        pending.put(image.id,new Pending(image)); continue;
                    }
                    if (SystemClock.elapsedRealtime()-previous.since<500) continue;
                    Uri uri=DocumentsContract.buildDocumentUriUsingTree(tree,image.id);
                    // Providers may announce a document before its bytes exist.
                    // A stable size plus a complete decode avoids consuming that
                    // one-shot callback while a screenshot is still being saved.
                    if (!complete(uri)) continue;
                    main.post(()-> {
                        if (closed) return;
                        close(); screenshot.accept(uri);
                    });
                    return;
                }
            } catch (Exception error) { failed(); }
            finally { main.post(()-> { polling=false; }); }
        });
    }
    private boolean complete(Uri uri) {
        Bitmap bitmap=null;
        try {
            BitmapFactory.Options options=new BitmapFactory.Options(); options.inJustDecodeBounds=true;
            try (InputStream input=resolver.openInputStream(uri)) { BitmapFactory.decodeStream(input,null,options); }
            if (options.outWidth<100 || options.outHeight<100 || (long)options.outWidth*options.outHeight>32000000) return false;
            options.inJustDecodeBounds=false;options.inSampleSize=1;
            while ((long)(options.outWidth/options.inSampleSize)*(options.outHeight/options.inSampleSize)>4000000)
                options.inSampleSize*=2;
            try (InputStream input=resolver.openInputStream(uri)) { bitmap=BitmapFactory.decodeStream(input,null,options); }
            return bitmap!=null;
        } catch (IOException error) { return false; }
        finally { if (bitmap!=null) bitmap.recycle(); }
    }
    private void failed() {
        main.post(()-> {
            if (closed) return;
            close();feedback.accept("The screenshot folder could not be read. Choose it again before pairing.");
        });
    }
    @Override public synchronized void close() {
        if (closed) return;
        closed=true;main.removeCallbacks(tick);main.removeCallbacks(timeout);
        cancellation.cancel();resolver.unregisterContentObserver(observer);worker.shutdownNow();
    }
}
