package com.thingcontrol.relayhost;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

/** Keep installed launch shortcuts without creating another engine-owning Activity. */
public final class MainActivity extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        Intent target = new Intent(getIntent());
        target.setClassName(this, "org.nicotine.android.HostActivity");
        target.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        startActivity(target);
        finish();
    }
}
