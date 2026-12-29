package com.thingcontrol.relayremote;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import java.io.Closeable;
import java.util.function.IntConsumer;

/** Advertise only a listening desktop, including during asynchronous teardown. */
public final class DesktopAdvertisement implements Closeable {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final NsdManager manager;
    private boolean registered;
    private boolean closed;
    private final NsdManager.RegistrationListener listener;

    public DesktopAdvertisement(Context context, int port, IntConsumer failed) {
        manager = context.getSystemService(NsdManager.class);
        listener = new NsdManager.RegistrationListener() {
            @Override public void onServiceRegistered(NsdServiceInfo info) {
                registered = true;
                if (closed) manager.unregisterService(this);
            }
            @Override public void onRegistrationFailed(NsdServiceInfo info, int error) { closed = true; failed.accept(error); }
            @Override public void onServiceUnregistered(NsdServiceInfo info) { registered = false; }
            @Override public void onUnregistrationFailed(NsdServiceInfo info, int error) { failed.accept(error); }
        };
        String name = Settings.Global.getString(context.getContentResolver(), "device_name");
        NsdServiceInfo info = new NsdServiceInfo();
        info.setServiceName((name == null ? Build.MODEL : name) + " · Relay Remote");
        info.setServiceType("_rfb._tcp.");
        info.setPort(port);
        info.setAttribute("profile", "relay-android");
        info.setAttribute("connection", "apple");
        info.setAttribute("codec", "H.264");
        main.post(() -> manager.registerService(info, NsdManager.PROTOCOL_DNS_SD, listener));
    }
    @Override public void close() {
        main.post(() -> {
            if (closed) return;
            closed = true;
            if (registered) manager.unregisterService(listener);
        });
    }
}
