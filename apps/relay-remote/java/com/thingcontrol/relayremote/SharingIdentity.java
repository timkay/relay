package com.thingcontrol.relayremote;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;
import java.security.SecureRandom;
import java.util.Arrays;

/** Preserve installed sharing credentials independently of the local ADB key. */
public final class SharingIdentity {
    public static final SharingIdentity INSTANCE = new SharingIdentity();
    private SharingIdentity() {}
    public String name(Context context) {
        String name = context.getSharedPreferences("host", Context.MODE_PRIVATE).getString("sharingName", "relay");
        return name == null ? "relay" : name;
    }
    public String password(Context context) {
        SharedPreferences preferences = context.getSharedPreferences("host", Context.MODE_PRIVATE);
        String saved = preferences.getString("sharingPassword", null);
        if (saved != null) return saved;
        byte[] bytes = new byte[18];
        new SecureRandom().nextBytes(bytes);
        String password = Base64.encodeToString(bytes, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
        Arrays.fill(bytes, (byte) 0);
        preferences.edit().putString("sharingPassword", password).apply();
        return password;
    }
}
