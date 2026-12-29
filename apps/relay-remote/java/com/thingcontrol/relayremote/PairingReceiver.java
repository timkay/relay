package com.thingcontrol.relayremote;

import android.app.RemoteInput;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;

/** Android notification reply entry point; never retain or log pairing codes. */
public final class PairingReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        Bundle result = RemoteInput.getResultsFromIntent(intent);
        CharSequence value = result == null ? null : result.getCharSequence("pair-code");
        if (value == null) return;
        context.startForegroundService(new Intent(context, HostService.class).setAction("pair")
                .putExtra("code", value.toString().trim()).putExtra("port", HostState.INSTANCE.getPairingPort()));
    }
}
