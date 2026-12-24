package com.thingcontrol.relay.probe;

import android.app.Activity;
import android.app.ActivityOptions;
import android.app.Presentation;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Process;
import android.util.DisplayMetrics;
import android.view.Surface;
import android.view.View;
import android.widget.TextView;
import java.io.File;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONArray;
import org.json.JSONObject;

/** Isolated, unprivileged virtual-display experiment. Only synthetic content. */
public final class DisplayProbe extends Activity {
    private final Handler main = new Handler();
    private final JSONArray results = new JSONArray();
    private HandlerThread worker;
    private Handler background;
    private String targetPackage;
    private TextView status;
    private int testIndex;
    private Trial current;
    private static final int[][] SIZES = {{1920,1080,160}, {2560,1440,160},
        {3840,2160,160}, {3840,2160,320}, {2560,1440,160}, {2560,1440,160}};

    private static final class Trial {
        final JSONObject result = new JSONObject();
        final AtomicInteger packets = new AtomicInteger();
        final AtomicInteger presentationFrames = new AtomicInteger();
        volatile int encodedWidth, encodedHeight;
        VirtualDisplay display;
        ImageReader reader;
        MediaCodec codec;
        Surface surface;
        Presentation presentation;
        volatile boolean finished;
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        status = new TextView(this);
        status.setText("Nicotine Relay virtual-display probe\nSynthetic content only. Phone resolution stays unchanged.");
        status.setTextSize(20);
        status.setPadding(24, 48, 24, 24);
        status.setTextColor(Color.WHITE);
        status.setBackgroundColor(Color.DKGRAY);
        setContentView(status);
        targetPackage = getIntent().getStringExtra("target");
        worker = new HandlerThread("display-probe");
        worker.start();
        background = new Handler(worker.getLooper());
        main.postDelayed(this::next, 500);
    }

    private void next() {
        if (testIndex == SIZES.length) { save(); status.append("\nFinished."); return; }
        int index = testIndex++;
        int[] size = SIZES[index];
        Trial trial = new Trial();
        current = trial;
        String mime = index == 4 ? "video/avc" : index == 5 ? "video/hevc" : null;
        try {
            trial.result.put("width", size[0]); trial.result.put("height", size[1]);
            trial.result.put("densityDpi", size[2]); trial.result.put("codec", mime);
            trial.result.put("probeUid", Process.myUid());
            trial.result.put("targetUid", getPackageManager().getApplicationInfo(targetPackage, 0).uid);
            if (mime == null) {
                trial.reader = ImageReader.newInstance(size[0], size[1], PixelFormat.RGBA_8888, 2);
                trial.surface = trial.reader.getSurface();
                trial.reader.setOnImageAvailableListener(reader -> {
                    if (trial.finished) return;
                    try (Image image = reader.acquireLatestImage()) {
                        if (image == null) return;
                        Image.Plane plane = image.getPlanes()[0];
                        ByteBuffer pixels = plane.getBuffer();
                        int offset = (image.getHeight() / 4) * plane.getRowStride()
                            + (image.getWidth() / 4) * plane.getPixelStride();
                        boolean green = (pixels.get(offset) & 255) == 0x22
                            && (pixels.get(offset + 1) & 255) == 0xcc
                            && (pixels.get(offset + 2) & 255) == 0x55;
                        if ((pixels.get(offset) & 255) == 0 && (pixels.get(offset + 1) & 255) == 0
                            && (pixels.get(offset + 2) & 255) == 255) trial.presentationFrames.incrementAndGet();
                        if (green) main.post(() -> finish(trial, "rendered other app"));
                    } catch (Exception error) {
                        if (!trial.finished) main.post(() -> finish(trial, error.toString()));
                    }
                }, background);
            } else {
                String name = mime.equals("video/avc") ? "c2.mtk.avc.encoder" : "c2.mtk.hevc.encoder";
                trial.codec = MediaCodec.createByCodecName(name);
                MediaFormat format = MediaFormat.createVideoFormat(mime, size[0], size[1]);
                format.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
                format.setInteger(MediaFormat.KEY_BIT_RATE, 8000000);
                format.setInteger(MediaFormat.KEY_FRAME_RATE, 30);
                format.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1);
                format.setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0);
                if (mime.equals("video/avc")) format.setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AVCProfileBaseline);
                trial.codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
                trial.surface = trial.codec.createInputSurface();
                trial.codec.start();
                background.post(() -> drain(trial));
            }
            DisplayManager manager = (DisplayManager)getSystemService(Context.DISPLAY_SERVICE);
            int flags = DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY | DisplayManager.VIRTUAL_DISPLAY_FLAG_PRESENTATION;
            if (getIntent().getBooleanExtra("public", false)) flags |= DisplayManager.VIRTUAL_DISPLAY_FLAG_PUBLIC;
            trial.display = manager.createVirtualDisplay("Relay probe " + index, size[0], size[1], size[2],
                trial.surface, flags);
            if (trial.display == null) throw new IllegalStateException("Virtual display was not created");
            int displayId = trial.display.getDisplay().getDisplayId();
            trial.result.put("displayId", displayId);
            DisplayMetrics metrics = new DisplayMetrics();
            trial.display.getDisplay().getRealMetrics(metrics);
            trial.result.put("displayWidth", metrics.widthPixels);
            trial.result.put("displayHeight", metrics.heightPixels);
            trial.result.put("displayDensityDpi", metrics.densityDpi);
            main.postDelayed(() -> present(trial, mime, displayId), 250);
            main.postDelayed(() -> finish(trial, "timeout"), 4000);
        } catch (Exception error) { finish(trial, error.toString()); }
    }

    private void present(Trial trial, String mime, int displayId) {
        if (trial.finished) return;
        try {
            trial.presentation = new Presentation(this, trial.display.getDisplay());
            trial.presentation.setContentView(new View(trial.presentation.getContext()) {
                private final Paint paint = new Paint();
                private int frame;
                @Override protected void onDraw(Canvas canvas) {
                    canvas.drawColor(Color.BLUE);
                    paint.setColor(Color.WHITE);
                    canvas.drawCircle(getWidth() / 2, 100 + frame++ % 200, 30, paint);
                    postInvalidateDelayed(33);
                }
            });
            trial.presentation.show();
            if (mime == null) main.postDelayed(() -> {
                try {
                    Intent content = new Intent().setComponent(new ComponentName(targetPackage, Content.class.getName()));
                    content.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_MULTIPLE_TASK);
                    ActivityOptions options = ActivityOptions.makeBasic().setLaunchDisplayId(displayId);
                    startActivity(content, options.toBundle());
                    trial.result.put("activityLaunchReturned", true);
                    trial.presentation.dismiss();
                } catch (Exception error) { finish(trial, error.toString()); }
            }, 250);
        } catch (Exception error) { finish(trial, error.toString()); }
    }

    private void drain(Trial trial) {
        try {
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            while (!trial.finished) {
                int index = trial.codec.dequeueOutputBuffer(info, 10000);
                if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat format = trial.codec.getOutputFormat();
                    trial.encodedWidth = format.getInteger(MediaFormat.KEY_WIDTH);
                    trial.encodedHeight = format.getInteger(MediaFormat.KEY_HEIGHT);
                }
                if (index >= 0) {
                    if (info.size > 0 && (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0)
                        trial.packets.incrementAndGet();
                    trial.codec.releaseOutputBuffer(index, false);
                    if (trial.packets.get() >= 30) {
                        main.post(() -> finish(trial, "encoded synthetic display"));
                        return;
                    }
                }
            }
        } catch (Exception error) {
            if (!trial.finished) main.post(() -> finish(trial, error.toString()));
        }
    }

    private void finish(Trial trial, String outcome) {
        if (trial.finished) return;
        trial.finished = true;
        try {
            trial.result.put("outcome", outcome);
            trial.result.put("encodedPackets", trial.packets.get());
            trial.result.put("encodedWidth", trial.encodedWidth);
            trial.result.put("encodedHeight", trial.encodedHeight);
            trial.result.put("presentationFrames", trial.presentationFrames.get());
            results.put(trial.result);
            status.append("\n" + trial.result.optInt("width") + " × " + trial.result.optInt("height") + ": " + outcome);
        } catch (Exception error) { throw new IllegalStateException(error); }
        if (trial.presentation != null) trial.presentation.dismiss();
        if (trial.display != null) trial.display.release();
        // Finish codec work on its owning thread before the next trial allocates.
        background.post(() -> {
            if (trial.codec != null) trial.codec.release();
            if (trial.reader != null) trial.reader.close();
            if (trial.surface != null && trial.reader == null) trial.surface.release();
            main.postDelayed(this::next, 300);
        });
    }

    private void save() {
        try {
            JSONObject report = new JSONObject();
            report.put("tests", results);
            report.put("uid", Process.myUid());
            report.put("finished", true);
            Files.write(new File(getFilesDir(), "limits.json").toPath(), report.toString(2).getBytes(StandardCharsets.UTF_8));
        } catch (Exception error) { throw new IllegalStateException(error); }
    }

    @Override public void onDestroy() {
        if (current != null && !current.finished) {
            current.finished = true;
            if (current.presentation != null) current.presentation.dismiss();
            if (current.display != null) current.display.release();
            background.post(() -> {
                if (current.codec != null) current.codec.release();
                if (current.reader != null) current.reader.close();
                if (current.surface != null && current.reader == null) current.surface.release();
            });
        }
        worker.quitSafely();
        super.onDestroy();
    }

    /** Installed under a different package/UID to test real cross-app launch. */
    public static final class Content extends Activity {
        @Override public void onCreate(Bundle state) {
            super.onCreate(state);
            setContentView(new View(this) {
                private final Paint paint = new Paint();
                private int frame;
                @Override protected void onDraw(Canvas canvas) {
                    canvas.drawColor(0xff22cc55);
                    paint.setColor(Color.BLACK); paint.setTextSize(32);
                    canvas.drawText("Independent display, frame " + frame++, 24, 80, paint);
                    canvas.drawCircle(getWidth() * .75f, 150 + frame % 200, 24, paint);
                    postInvalidateDelayed(33);
                }
            });
        }
    }
}
