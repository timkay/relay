package com.thingcontrol.relayremote;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.os.ParcelFileDescriptor;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.system.Os;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.net.Socket;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Comparator;
import java.util.zip.ZipFile;
import org.json.JSONObject;
import org.nicotine.runtime.Bridge;

/** Shell process lifecycle only. Display, input and wire protocols live in JS. */
public final class HelperBootstrap {
    private static String configuration;
    private static volatile boolean finishRequested;
    public static void finish() { finishRequested = true; }
    public static String configuration() { return configuration; }

    public static void main(String[] arguments) {
        Path directory = null;
        boolean started = false;
        Socket control = null;
        try {
            if (Process.myUid() != 2000) throw new IllegalStateException("User-authorized shell startup is required");
            if (arguments.length == 2) {
                control = new Socket("127.0.0.1", Integer.parseInt(arguments[0]));
                control.getOutputStream().write((arguments[1] + '\n').getBytes(java.nio.charset.StandardCharsets.US_ASCII));
                control.getOutputStream().flush();
                try (ParcelFileDescriptor descriptor = ParcelFileDescriptor.fromSocket(control)) {
                    Os.dup2(descriptor.getFileDescriptor(), 0);
                    Os.dup2(descriptor.getFileDescriptor(), 1);
                    Os.dup2(descriptor.getFileDescriptor(), 2);
                }
            }
            if (Looper.myLooper() == null) Looper.prepare();
            Class<?> type = Class.forName("android.app.ActivityThread");
            Object thread = type.getMethod("systemMain").invoke(null);
            Context system = (Context) type.getMethod("getSystemContext").invoke(thread);
            Context context = system.createPackageContext("com.android.shell", 0);
            // Read exactly one line; leave subsequent stdin commands for JS.
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            InputStream initial = control == null ? System.in : control.getInputStream();
            for (int value; (value = initial.read()) != -1 && value != '\n';) {
                if (bytes.size() == 4096) throw new IllegalArgumentException("Helper configuration exceeds limit");
                bytes.write(value);
            }
            configuration = bytes.toString("UTF-8");
            if (configuration.isEmpty()) throw new IllegalArgumentException("Missing helper configuration");
            File apk = new File(System.getenv("CLASSPATH"));
            if (!apk.isFile()) throw new IllegalArgumentException("Helper APK is unavailable");
            directory = Files.createTempDirectory(new File("/data/local/tmp").toPath(), "relay-helper-");
            Path bundle = directory.resolve("helper.nic");
            try (ZipFile source = new ZipFile(apk); InputStream input = source.getInputStream(source.getEntry("assets/helper.nic"))) {
                Files.copy(input, bundle);
            }
            Os.setenv("HOME", directory.toString(), true);
            Os.setenv("XDG_CONFIG_HOME", directory.toString(), true);
            Os.setenv("XDG_DATA_HOME", directory.toString(), true);
            String packageName = context.getPackageManager().getPackageArchiveInfo(apk.getPath(), 0).packageName;
            ApplicationInfo application = context.getPackageManager().getApplicationInfo(packageName, 0);
            System.load(engineLibrary(application, directory).getPath());
            Bridge.start(bundle.toString(), context);
            started = true;
            Handler handler = new Handler(Looper.myLooper());
            handler.post(new Runnable() {
                @Override public void run() {
                    try {
                        if (finishRequested) { Looper.myLooper().quitSafely(); return; }
                        Bridge.pump(); handler.postDelayed(this, 10);
                    }
                    catch (Throwable error) { report(error); Looper.myLooper().quitSafely(); }
                }
            });
            Looper.loop();
        } catch (Throwable error) { report(error); }
        finally {
            configuration = null;
            if (started) Bridge.stop();
            if (control != null) try { control.close(); }
            catch (Exception error) { android.util.Log.w("RelayRemote", "Could not close sharing control", error); }
            if (directory != null) try (java.util.stream.Stream<Path> paths = Files.walk(directory)) {
                paths.sorted(Comparator.reverseOrder()).forEach(path -> { try { Files.delete(path); } catch (Exception ignored) {} });
            } catch (Exception ignored) {}
        }
    }
    /** Play keeps uncompressed native libraries in an ABI split instead of extracting them. */
    private static File engineLibrary(ApplicationInfo application, Path directory) throws Exception {
        File installed = new File(application.nativeLibraryDir, "libnicotine.so");
        if (installed.isFile()) return installed;
        java.util.List<String> archives = new java.util.ArrayList<>();
        archives.add(application.sourceDir);
        if (application.splitSourceDirs != null) java.util.Collections.addAll(archives, application.splitSourceDirs);
        String[] architectures = Process.is64Bit() ? Build.SUPPORTED_64_BIT_ABIS : Build.SUPPORTED_32_BIT_ABIS;
        for (String architecture : architectures) for (String archive : archives) {
            try (ZipFile source = new ZipFile(archive)) {
                java.util.zip.ZipEntry entry = source.getEntry("lib/" + architecture + "/libnicotine.so");
                if (entry == null) continue;
                Path library = directory.resolve("libnicotine.so");
                try (InputStream input = source.getInputStream(entry)) { Files.copy(input, library); }
                return library.toFile();
            }
        }
        throw new IllegalStateException("The installed app has no engine for this device's architecture");
    }
    private static void report(Throwable error) {
        java.util.Map<String, String> fields = new java.util.LinkedHashMap<>();
        fields.put("status", "Sharing failed: " + error);
        fields.put("error", error.toString());
        System.out.println("RELAY_REMOTE=" + new JSONObject(fields));
        System.out.flush();
    }
}
