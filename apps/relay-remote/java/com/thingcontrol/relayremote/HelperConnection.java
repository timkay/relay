package com.thingcontrol.relayremote;

import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.function.Consumer;

/** The foreground service owns sharing; ADB is only its privileged launcher. */
public final class HelperConnection implements AutoCloseable {
    private final ServerSocket listener;
    private final String token;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable startupTimeout = this::close;
    private volatile Socket connection;
    private volatile LocalAdb launcher;
    private volatile boolean closed;
    private volatile boolean controlConnected;
    private volatile Exception launchFailure;
    public synchronized void sendDeviceInfo(String info) throws IOException {
        Socket active=connection;
        if (closed || !controlConnected || active==null) return;
        active.getOutputStream().write(("device-info "+info+'\n').getBytes(StandardCharsets.UTF_8));
        active.getOutputStream().flush();
    }

    public HelperConnection() throws IOException {
        listener = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
        byte[] secret = new byte[32];
        new SecureRandom().nextBytes(secret);
        StringBuilder text = new StringBuilder(64);
        for (byte value : secret) text.append(String.format("%02x", value & 255));
        token = text.toString();
    }

    public void run(LocalAdb client, int port, String apk, String configuration, Consumer<String> status) throws Exception {
        main.postDelayed(startupTimeout, 15000);
        try {
            launcher = client;
            if (closed) throw new IOException("Sharing startup cancelled");
            // Keep ADB alive until the detached process authenticates its own
            // control connection. Backgrounding a shell job races ADB exit.
            Thread launch = new Thread(() -> {
                try (LocalAdb launching = client) {
                    launching.detachedHelper(port, apk, listener.getLocalPort(), token);
                } catch (Exception error) {
                    if (!controlConnected && !closed) { launchFailure = error; close(); }
                } finally { launcher = null; }
            }, "RelayRemote-launch");
            launch.setDaemon(true);
            launch.start();
            while (!closed) {
                Socket accepted = listener.accept();
                connection = accepted;
                if (closed) { accepted.close(); break; }
                accepted.setSoTimeout(5000);
                byte[] supplied = new byte[65];
                InputStream input = accepted.getInputStream();
                int size = 0;
                for (int value; size < supplied.length && (value = input.read()) != -1 && value != '\n';)
                    supplied[size++] = (byte)value;
                if (!MessageDigest.isEqual(token.getBytes(StandardCharsets.US_ASCII),
                        java.util.Arrays.copyOf(supplied,size))) {
                    accepted.close(); connection = null; continue;
                }
                accepted.setSoTimeout(0);
                main.removeCallbacks(startupTimeout);
                synchronized (this) {
                    accepted.getOutputStream().write((configuration + '\n').getBytes(StandardCharsets.UTF_8));
                    accepted.getOutputStream().flush();
                    controlConnected = true;
                }
                client.close();
                ByteArrayOutputStream line = new ByteArrayOutputStream();
                for (int value; (value = input.read()) != -1;) {
                    if (value == '\n') { status.accept(line.toString("UTF-8")); line.reset(); }
                    else {
                        if (line.size() >= 16384) throw new IOException("Helper response too large");
                        line.write(value);
                    }
                }
                return;
            }
        } catch (Exception error) {
            if (launchFailure != null) throw launchFailure;
            throw error;
        } finally { close(); }
    }

    @Override public synchronized void close() {
        if (closed) return;
        closed = true;
        main.removeCallbacks(startupTimeout);
        LocalAdb starting = launcher;
        if (starting != null) starting.close();
        Socket active = connection;
        connection = null;
        // EOF on this service-owned channel is an intentional stop. Losing
        // wireless ADB no longer closes the helper's stdin or its listener.
        try { if (active != null) active.close(); }
        catch (IOException error) { Log.w("RelayRemote", "Could not close sharing control", error); }
        try { listener.close(); }
        catch (IOException error) { Log.w("RelayRemote", "Could not close sharing listener", error); }
    }
}
